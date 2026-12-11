#include "PhotoMuxer.hpp"
#include <filesystem>
#include <fstream>
#include <sstream>
#include <regex>
#include <algorithm>
#include <chrono>
#include <iostream>
#include <unordered_set>
#include <nlohmann/json.hpp>

namespace fs = std::filesystem;

namespace livephotobridge {

namespace {

bool isIgnoredSystemPath(const fs::path& p) {
    std::string filename = p.filename().string();
    if (filename.empty()) return true;
    if (filename.starts_with(".") || filename.starts_with("._")) return true;

    std::string lowerName = filename;
    std::transform(lowerName.begin(), lowerName.end(), lowerName.begin(), ::tolower);
    if (lowerName == "thumbs.db" || lowerName == "desktop.ini" || lowerName == ".ds_store") {
        return true;
    }

    // Check directory components for hidden folders or __MACOSX
    for (const auto& part : p) {
        std::string partStr = part.string();
        if (partStr == "." || partStr == "..") continue;
        if (partStr.starts_with(".") || partStr == "__MACOSX") {
            return true;
        }
    }
    return false;
}

bool isSupportedMediaExtension(const std::string& extLower) {
    static const std::unordered_set<std::string> s_mediaExts = {
        // Live Photo eligible
        "jpg", "jpeg", "heic", "heif",
        // Live Video eligible
        "mov", "mp4",
        // Other photos / images
        "png", "webp", "gif", "bmp", "tiff", "tif", "avif",
        "raw", "dng", "cr2", "nef", "arw", "rw2", "orf", "pef",
        // Other videos
        "m4v", "webm", "mkv", "avi", "3gp", "ts"
    };
    std::string ext = (!extLower.empty() && extLower[0] == '.') ? extLower.substr(1) : extLower;
    return s_mediaExts.find(ext) != s_mediaExts.end();
}

} // anonymous namespace

PhotoMuxer::PhotoMuxer(std::shared_ptr<IParser> parser,
                       std::shared_ptr<IModifier> jpegModifier,
                       std::shared_ptr<IModifier> heicModifier,
                       std::shared_ptr<ITransporter> transporter,
                       std::shared_ptr<IConverter> converter)
    : m_parser(std::move(parser))
    , m_jpegModifier(std::move(jpegModifier))
    , m_heicModifier(std::move(heicModifier))
    , m_transporter(std::move(transporter))
    , m_converter(std::move(converter)) {}

void PhotoMuxer::emitProgress(const std::string& msg, float percentage) {
    if (m_progressCb) {
        m_progressCb(msg, percentage);
    }
}

void PhotoMuxer::emitLog(const std::string& msg) {
    if (m_logCb) {
        m_logCb(msg);
    }
}

std::string PhotoMuxer::getDatePart(const std::string& createDate) {
    if (createDate.empty()) return "";
    size_t spacePos = createDate.find(' ');
    if (spacePos != std::string::npos) {
        return createDate.substr(0, spacePos);
    }
    return createDate;
}

std::string PhotoMuxer::normalizeStarredStem(const std::string& rawEntry) {
    auto trim = [](std::string s) {
        const char* ws = " \t\r\n\"'";
        size_t first = s.find_first_not_of(ws);
        if (first == std::string::npos) return std::string{};
        size_t last = s.find_last_not_of(ws);
        return s.substr(first, last - first + 1);
    };

    std::string s = trim(rawEntry);
    if (s.empty()) return "";

    // Strip any directory prefix (/ or \)
    size_t slashPos = s.find_last_of("/\\");
    if (slashPos != std::string::npos) {
        s = s.substr(slashPos + 1);
    }

    // Strip extension if it is a recognized media extension
    size_t dotPos = s.find_last_of('.');
    if (dotPos != std::string::npos && dotPos > 0) {
        std::string extLower = s.substr(dotPos + 1);
        std::transform(extLower.begin(), extLower.end(), extLower.begin(), ::tolower);
        if (isSupportedMediaExtension(extLower)) {
            s = s.substr(0, dotPos);
        }
    }

    // Strip trailing .MP or _MP (case-insensitive)
    if (s.size() > 3) {
        std::string tail3 = s.substr(s.size() - 3);
        std::transform(tail3.begin(), tail3.end(), tail3.begin(), ::toupper);
        if (tail3 == ".MP" || tail3 == "_MP") {
            s = s.substr(0, s.size() - 3);
        }
    }

    // Strip trailing _starred suffix(es) (case-insensitive)
    while (s.size() > 8) {
        std::string tail8 = s.substr(s.size() - 8);
        std::transform(tail8.begin(), tail8.end(), tail8.begin(), ::toupper);
        if (tail8 == "_STARRED") {
            s = s.substr(0, s.size() - 8);
        } else {
            break;
        }
    }

    // Strip iOS Photos duplicate suffix like " Copy" or " Copy 2"
    s = std::regex_replace(s, std::regex("\\s+copy(?:\\s+\\d+)?$", std::regex::icase), "");

    s = trim(s);
    std::transform(s.begin(), s.end(), s.begin(), ::toupper);
    return s;
}

std::unordered_set<std::string> PhotoMuxer::parseStarredListContent(const std::string& content) {
    std::unordered_set<std::string> result;
    if (content.empty()) return result;

    std::string body = content;
    // Strip UTF-8 BOM if present
    if (body.size() >= 3 &&
        static_cast<unsigned char>(body[0]) == 0xEF &&
        static_cast<unsigned char>(body[1]) == 0xBB &&
        static_cast<unsigned char>(body[2]) == 0xBF) {
        body = body.substr(3);
    }

    size_t firstNonWs = body.find_first_not_of(" \t\r\n");
    if (firstNonWs == std::string::npos) return result;

    char firstChar = body[firstNonWs];
    if (firstChar == '{' || firstChar == '[') {
        auto j = nlohmann::json::parse(body.substr(firstNonWs), nullptr, false);
        if (!j.is_discarded()) {
            auto collectArray = [&](const nlohmann::json& arr) {
                if (!arr.is_array()) return;
                for (const auto& item : arr) {
                    if (item.is_string()) {
                        std::string norm = normalizeStarredStem(item.get<std::string>());
                        if (!norm.empty()) result.insert(norm);
                    }
                }
            };

            if (j.is_array()) {
                collectArray(j);
            } else if (j.is_object()) {
                for (const char* key : {"starred", "favorites", "photos", "images", "files", "items"}) {
                    auto it = j.find(key);
                    if (it != j.end() && it->is_array()) {
                        collectArray(*it);
                    }
                }
            }
            return result;
        }
    }

    // Fallback: newline or comma separated plain text (.txt / .csv)
    std::istringstream stream(body);
    std::string line;
    while (std::getline(stream, line)) {
        size_t start = line.find_first_not_of(" \t\r\n");
        if (start == std::string::npos) continue;
        if (line[start] == '#' || (start + 1 < line.size() && line[start] == '/' && line[start + 1] == '/')) {
            continue;
        }
        std::istringstream lineStream(line);
        std::string token;
        while (std::getline(lineStream, token, ',')) {
            std::string norm = normalizeStarredStem(token);
            if (!norm.empty()) {
                result.insert(norm);
            }
        }
    }
    return result;
}

std::unordered_set<std::string> PhotoMuxer::loadStarredListFile(const std::string& filePath, std::string* errorOut) {
    std::ifstream in(filePath, std::ios::binary);
    if (!in.is_open()) {
        if (errorOut) {
            *errorOut = "Could not open starred list file: " + filePath;
        }
        return {};
    }
    std::ostringstream ss;
    ss << in.rdbuf();
    return parseStarredListContent(ss.str());
}

std::string PhotoMuxer::applyStarredStem(const std::string& stem) {
    std::string lower = stem;
    std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
    if (lower.find("_starred") != std::string::npos) {
        return stem;
    }
    return stem + "_starred";
}

std::string PhotoMuxer::applyStarredFilename(const std::string& filename) {
    fs::path p(filename);
    std::string stem = p.stem().string();
    std::string ext = p.extension().string();
    if (stem.empty()) return filename;

    if (stem.size() > 3) {
        std::string tail3 = stem.substr(stem.size() - 3);
        std::transform(tail3.begin(), tail3.end(), tail3.begin(), ::toupper);
        if (tail3 == ".MP" || tail3 == "_MP") {
            std::string innerStem = stem.substr(0, stem.size() - 3);
            std::string mpSuffix = stem.substr(stem.size() - 3);
            return applyStarredStem(innerStem) + mpSuffix + ext;
        }
    }
    return applyStarredStem(stem) + ext;
}

std::unordered_set<std::string> PhotoMuxer::resolveStarredSet(const PipelineOptions& options, PipelineResult& result) {
    std::unordered_set<std::string> starredSet;
    if (!options.starredListPath.empty()) {
        std::string err;
        starredSet = loadStarredListFile(options.starredListPath, &err);
        if (!err.empty()) {
            result.errors.push_back(err);
            emitLog(err);
        } else {
            emitLog("Loaded " + std::to_string(starredSet.size()) + " starred entries from " + options.starredListPath);
        }
    }
    for (const auto& name : options.starredNames) {
        std::string norm = normalizeStarredStem(name);
        if (!norm.empty()) {
            starredSet.insert(norm);
        }
    }
    return starredSet;
}

FileItem PhotoMuxer::inspectFile(const std::string& pathStr) {
    FileItem item;
    fs::path p(pathStr);
    if (isIgnoredSystemPath(p)) {
        item.type = FileType::Unknown;
        item.format = FileFormat::Unknown;
        return item;
    }

    item.path = fs::absolute(p).string();
    item.filename = p.filename().string();
    item.stem = p.stem().string();
    item.extension = p.extension().string();

    std::string extLower = item.extension;
    std::transform(extLower.begin(), extLower.end(), extLower.begin(), ::tolower);

    if (!isSupportedMediaExtension(extLower)) {
        item.type = FileType::Unknown;
        item.format = FileFormat::Unknown;
        return item;
    }

    // Check if filename stem contains _starred (case-insensitive)
    std::string stemLower = item.stem;
    std::transform(stemLower.begin(), stemLower.end(), stemLower.begin(), ::tolower);
    item.isStarred = (stemLower.find("_starred") != std::string::npos);

    std::string stemUpper = item.stem;
    std::transform(stemUpper.begin(), stemUpper.end(), stemUpper.begin(), ::toupper);
    bool isExistingMP = stemUpper.ends_with(".MP") || stemUpper.ends_with("_MP") ||
                        stemUpper.find(".MP.") != std::string::npos || stemUpper.find("_MP.") != std::string::npos;
    if (isExistingMP) {
        // Existing motion photos pass through without re-muxing
        item.type = FileType::Media;
        item.format = FileFormat::Other;
    } else if (extLower == ".jpg" || extLower == ".jpeg") {
        item.type = FileType::Photo;
        item.format = FileFormat::JPEG;
    } else if (extLower == ".heic" || extLower == ".heif") {
        item.type = FileType::Photo;
        item.format = FileFormat::HEIC;
    } else if (extLower == ".mov") {
        item.type = FileType::Video;
        item.format = FileFormat::MOV;
    } else if (extLower == ".mp4") {
        item.type = FileType::Video;
        item.format = FileFormat::MP4;
    } else if (extLower == ".png") {
        item.type = FileType::Media;
        item.format = FileFormat::PNG;
    } else if (extLower == ".webp") {
        item.type = FileType::Media;
        item.format = FileFormat::WEBP;
    } else if (extLower == ".gif") {
        item.type = FileType::Media;
        item.format = FileFormat::GIF;
    } else {
        item.type = FileType::Media;
        item.format = FileFormat::Other;
    }

    std::error_code ec;
    item.fileSize = fs::file_size(p, ec);
    if (ec) item.fileSize = 0;

    return item;
}

std::vector<FileItem> PhotoMuxer::scanDirectory(const std::string& dirPath, bool recurse) {
    std::vector<FileItem> results;
    fs::path dir(dirPath);
    if (!fs::exists(dir) || !fs::is_directory(dir)) {
        return results;
    }

    auto scanEntry = [&](const fs::directory_entry& entry) {
        if (entry.is_regular_file()) {
            FileItem item = inspectFile(entry.path().string());
            if (item.type != FileType::Unknown) {
                results.push_back(item);
            }
        }
    };

    if (recurse) {
        for (auto it = fs::recursive_directory_iterator(dir, fs::directory_options::skip_permission_denied);
             it != fs::recursive_directory_iterator(); ++it) {
            if (it->is_directory()) {
                std::string name = it->path().filename().string();
                if (name.starts_with(".") || name == "__MACOSX") {
                    it.disable_recursion_pending();
                    continue;
                }
            } else if (it->is_regular_file()) {
                scanEntry(*it);
            }
        }
    } else {
        for (const auto& entry : fs::directory_iterator(dir, fs::directory_options::skip_permission_denied)) {
            if (entry.is_regular_file()) {
                scanEntry(entry);
            }
        }
    }

    return results;
}

bool PhotoMuxer::appendBinaryFile(const std::string& targetPath, const std::string& sourceToAppend, bool wrapInMpvdBox) {
    std::ifstream src(sourceToAppend, std::ios::binary | std::ios::ate);
    if (!src.is_open()) return false;

    uint64_t videoSize = static_cast<uint64_t>(src.tellg());
    src.seekg(0, std::ios::beg);

    std::ofstream dst(targetPath, std::ios::binary | std::ios::app);
    if (!dst.is_open()) return false;

    if (wrapInMpvdBox) {
        // ISOBMFF top-level MotionPhotoVideoData ('mpvd') box header required for HEIC/AVIF Motion Photos
        if (videoSize + 8 <= 0xFFFFFFFFULL) {
            uint32_t boxSize = static_cast<uint32_t>(videoSize + 8);
            uint8_t hdr[8] = {
                static_cast<uint8_t>((boxSize >> 24) & 0xFF),
                static_cast<uint8_t>((boxSize >> 16) & 0xFF),
                static_cast<uint8_t>((boxSize >> 8) & 0xFF),
                static_cast<uint8_t>(boxSize & 0xFF),
                'm', 'p', 'v', 'd'
            };
            dst.write(reinterpret_cast<const char*>(hdr), 8);
        } else {
            uint64_t boxSize = videoSize + 16;
            uint8_t hdr[16] = {
                0, 0, 0, 1,
                'm', 'p', 'v', 'd',
                static_cast<uint8_t>((boxSize >> 56) & 0xFF),
                static_cast<uint8_t>((boxSize >> 48) & 0xFF),
                static_cast<uint8_t>((boxSize >> 40) & 0xFF),
                static_cast<uint8_t>((boxSize >> 32) & 0xFF),
                static_cast<uint8_t>((boxSize >> 24) & 0xFF),
                static_cast<uint8_t>((boxSize >> 16) & 0xFF),
                static_cast<uint8_t>((boxSize >> 8) & 0xFF),
                static_cast<uint8_t>(boxSize & 0xFF)
            };
            dst.write(reinterpret_cast<const char*>(hdr), 16);
        }
    }

    constexpr size_t BUFFER_SIZE = 64 * 1024; // 64 KB buffer
    std::vector<char> buffer(BUFFER_SIZE);

    while (src.read(buffer.data(), buffer.size()) || src.gcount() > 0) {
        dst.write(buffer.data(), src.gcount());
    }

    return dst.good();
}

std::vector<LivePhotoPair> PhotoMuxer::matchPairs(
    const std::vector<FileItem>& files,
    const std::unordered_map<std::string, Metadata>& metadataMap) {

    std::vector<LivePhotoPair> matchedPairs;
    std::vector<FileItem> photos;
    std::vector<FileItem> videos;
    std::vector<FileItem> otherMedia;
    std::vector<bool> photoMatched;
    std::vector<bool> videoMatched;

    for (const auto& f : files) {
        if (f.type == FileType::Photo) {
            photos.push_back(f);
        } else if (f.type == FileType::Video) {
            videos.push_back(f);
        } else if (f.type == FileType::Media) {
            otherMedia.push_back(f);
        }
    }

    photoMatched.resize(photos.size(), false);
    videoMatched.resize(videos.size(), false);

    // Helper to get metadata for a file
    auto getMeta = [&](const FileItem& item) -> Metadata {
        auto it = metadataMap.find(item.path);
        if (it != metadataMap.end()) return it->second;
        return Metadata{};
    };

    // TIER 1: Match by Apple ContentIdentifier UUID (100% collision-proof)
    std::unordered_map<std::string, std::vector<size_t>> photoByUuid;
    for (size_t i = 0; i < photos.size(); ++i) {
        Metadata m = getMeta(photos[i]);
        if (!m.contentIdentifier.empty()) {
            photoByUuid[m.contentIdentifier].push_back(i);
        }
    }

    for (size_t vIdx = 0; vIdx < videos.size(); ++vIdx) {
        Metadata vMeta = getMeta(videos[vIdx]);
        if (vMeta.contentIdentifier.empty()) continue;

        auto it = photoByUuid.find(vMeta.contentIdentifier);
        if (it != photoByUuid.end() && !it->second.empty()) {
            // Find closest photo in the UUID list
            size_t chosenPIdx = it->second.front();
            for (size_t pCandidate : it->second) {
                if (!photoMatched[pCandidate]) {
                    chosenPIdx = pCandidate;
                    break;
                }
            }

            if (!photoMatched[chosenPIdx]) {
                photoMatched[chosenPIdx] = true;
                videoMatched[vIdx] = true;

                LivePhotoPair pair;
                pair.photo = photos[chosenPIdx];
                pair.video = videos[vIdx];
                pair.metadata = getMeta(photos[chosenPIdx]);
                pair.isPair = true;
                pair.isStarred = photos[chosenPIdx].isStarred || videos[vIdx].isStarred;
                matchedPairs.push_back(pair);
            }
        }
    }

    // TIER 2: Match by (CreateDate, BaseName stem) pattern
    for (size_t vIdx = 0; vIdx < videos.size(); ++vIdx) {
        if (videoMatched[vIdx]) continue;

        Metadata vMeta = getMeta(videos[vIdx]);
        std::string vDate = getDatePart(vMeta.createDate);
        std::regex stemPattern("^" + videos[vIdx].stem + "(_\\d+)?$", std::regex::icase);

        for (size_t pIdx = 0; pIdx < photos.size(); ++pIdx) {
            if (photoMatched[pIdx]) continue;

            Metadata pMeta = getMeta(photos[pIdx]);
            std::string pDate = getDatePart(pMeta.createDate);

            bool dateMatches = (!vDate.empty() && vDate == pDate);
            bool stemMatches = std::regex_match(photos[pIdx].stem, stemPattern);

            if (stemMatches && (dateMatches || vDate.empty() || pDate.empty())) {
                photoMatched[pIdx] = true;
                videoMatched[vIdx] = true;

                LivePhotoPair pair;
                pair.photo = photos[pIdx];
                pair.video = videos[vIdx];
                pair.metadata = pMeta;
                pair.isPair = true;
                pair.isStarred = photos[pIdx].isStarred || videos[vIdx].isStarred;
                matchedPairs.push_back(pair);
                break;
            }
        }
    }

    // TIER 3: Match by identical stem in the exact same parent directory (fallback)
    for (size_t vIdx = 0; vIdx < videos.size(); ++vIdx) {
        if (videoMatched[vIdx]) continue;

        fs::path vDir = fs::path(videos[vIdx].path).parent_path();
        for (size_t pIdx = 0; pIdx < photos.size(); ++pIdx) {
            if (photoMatched[pIdx]) continue;

            fs::path pDir = fs::path(photos[pIdx].path).parent_path();
            if (pDir == vDir && photos[pIdx].stem == videos[vIdx].stem) {
                photoMatched[pIdx] = true;
                videoMatched[vIdx] = true;

                LivePhotoPair pair;
                pair.photo = photos[pIdx];
                pair.video = videos[vIdx];
                pair.metadata = getMeta(photos[pIdx]);
                pair.isPair = true;
                pair.isStarred = photos[pIdx].isStarred || videos[vIdx].isStarred;
                matchedPairs.push_back(pair);
                break;
            }
        }
    }

    // Collect unmatched photos and videos
    for (size_t pIdx = 0; pIdx < photos.size(); ++pIdx) {
        if (!photoMatched[pIdx]) {
            LivePhotoPair single;
            single.photo = photos[pIdx];
            single.metadata = getMeta(photos[pIdx]);
            single.isPair = false;
            single.isStarred = photos[pIdx].isStarred;
            matchedPairs.push_back(single);
        }
    }

    for (size_t vIdx = 0; vIdx < videos.size(); ++vIdx) {
        if (!videoMatched[vIdx]) {
            LivePhotoPair single;
            single.video = videos[vIdx];
            single.metadata = getMeta(videos[vIdx]);
            single.isPair = false;
            single.isStarred = videos[vIdx].isStarred;
            matchedPairs.push_back(single);
        }
    }

    // Collect standalone other media (pass-through)
    for (const auto& item : otherMedia) {
        LivePhotoPair single;
        single.media = item;
        single.isPair = false;
        single.isStarred = item.isStarred;
        matchedPairs.push_back(single);
    }

    return matchedPairs;
}

bool PhotoMuxer::muxPair(const LivePhotoPair& pair,
                         const std::string& outputDir,
                         const PipelineOptions& options,
                         std::string& outPath) {
    if (!pair.isValid()) return false;

    fs::path outDirectory;
    if (outputDir.empty()) {
        outDirectory = fs::path(pair.photo.path).parent_path();
    } else if (options.recurse && !options.inputDir.empty()) {
        std::error_code ec;
        fs::path relDir = fs::relative(fs::path(pair.photo.path).parent_path(), options.inputDir, ec);
        if (!ec && !relDir.empty() && relDir != ".") {
            outDirectory = fs::path(outputDir) / relDir;
        } else {
            outDirectory = fs::path(outputDir);
        }
    } else {
        outDirectory = fs::path(outputDir);
    }
    std::error_code ec;
    fs::create_directories(outDirectory, ec);

    // Determine target format and filename
    std::string outStem = pair.isStarred ? applyStarredStem(pair.photo.stem) : pair.photo.stem;
    std::string baseName = outStem + ".MP" + pair.photo.extension;
    fs::path targetMotionPhoto = outDirectory / baseName;
    outPath = targetMotionPhoto.string();

    std::string workingPhotoPath = pair.photo.path;

    // Optional HEIC -> JPG conversion
    if (options.convertHeicToJpg && pair.photo.format == FileFormat::HEIC && m_converter) {
        fs::path convertedPath = outDirectory / (outStem + ".JPG");
        std::string res = m_converter->convertHeicToJpg(pair.photo.path, convertedPath.string());
        if (!res.empty()) {
            workingPhotoPath = res;
            targetMotionPhoto = outDirectory / (outStem + ".MP.JPG");
            outPath = targetMotionPhoto.string();
        }
    }

    // Step 1: Copy clean image to target destination first
    fs::copy_file(workingPhotoPath, targetMotionPhoto, fs::copy_options::overwrite_existing, ec);
    if (ec) {
        emitLog("Error copying photo to destination: " + ec.message());
        return false;
    }

    // Get companion video size and presentation timestamp
    uint64_t videoSize = pair.video.fileSize;
    if (videoSize == 0) {
        videoSize = fs::file_size(pair.video.path, ec);
    }
    int64_t presentationTs = pair.metadata.getPresentationTimestampUs();

    // Step 2: Inject Google Camera XMP tags FIRST
    std::string targetExt = targetMotionPhoto.extension().string();
    std::transform(targetExt.begin(), targetExt.end(), targetExt.begin(), ::tolower);
    bool isJpeg = (targetExt == ".jpg" || targetExt == ".jpeg");
    bool isHeic = (targetExt == ".heic" || targetExt == ".heif");
    bool tagSuccess = false;

    if (isJpeg) {
        if (m_jpegModifier) {
            tagSuccess = m_jpegModifier->addXmpData(targetMotionPhoto.string(), videoSize, presentationTs, pair.isStarred);
        }
    } else if (isHeic) {
        if (m_heicModifier) {
            tagSuccess = m_heicModifier->addXmpData(targetMotionPhoto.string(), videoSize, presentationTs, pair.isStarred);
        }
    }

    if (!tagSuccess) {
        emitLog("Warning: Tagging step reported failure for " + targetMotionPhoto.filename().string());
        // We still proceed with append if requested, or return false
    }

    // Step 3: Append raw video bytes SECOND (wrapped in 'mpvd' box for HEIC containers)
    if (!appendBinaryFile(targetMotionPhoto.string(), pair.video.path, isHeic)) {
        emitLog("Error appending video bytes to " + targetMotionPhoto.filename().string());
        return false;
    }

    // Step 4: Optional Transport
    if (m_transporter) {
        m_transporter->sendFile(targetMotionPhoto.string(), outputDir);
    }

    // Step 5: Optional delete originals
    if (options.deleteOriginals) {
        fs::remove(pair.photo.path, ec);
        fs::remove(pair.video.path, ec);
        if (workingPhotoPath != pair.photo.path && fs::exists(workingPhotoPath)) {
            fs::remove(workingPhotoPath, ec);
        }
    }

    return true;
}

PipelineResult PhotoMuxer::processDirectory(const PipelineOptions& options) {
    auto startTime = std::chrono::high_resolution_clock::now();
    PipelineResult result;

    std::unordered_set<std::string> starredSet = resolveStarredSet(options, result);
    if (!options.starredListPath.empty() && !result.errors.empty()) {
        return result;
    }

    emitProgress("Scanning directory for Live Photos...", 5.0f);
    std::vector<FileItem> files = scanDirectory(options.inputDir, options.recurse);
    if (files.empty()) {
        emitLog("No media files found in directory: " + options.inputDir);
        return result;
    }

    if (!starredSet.empty()) {
        for (auto& f : files) {
            if (!f.isStarred) {
                std::string norm = normalizeStarredStem(f.filename);
                if (!norm.empty() && starredSet.count(norm) > 0) {
                    f.isStarred = true;
                }
            }
        }
    }

    // Phase 1: Header metadata extraction (Sequential, low RAM)
    emitProgress("Extracting metadata...", 15.0f);
    std::vector<std::string> paths;
    paths.reserve(files.size());
    for (const auto& f : files) paths.push_back(f.path);

    std::unordered_map<std::string, Metadata> metaMap;
    if (m_parser) {
        metaMap = m_parser->extractMetadataBatch(paths);
    }

    // Phase 1: 3-Tier Pairing
    emitProgress("Grouping and matching pairs...", 30.0f);
    std::vector<LivePhotoPair> allPairs = matchPairs(files, metaMap);

    std::vector<LivePhotoPair> validPairs;
    std::vector<LivePhotoPair> unmatchedItems;

    for (const auto& p : allPairs) {
        if (p.isValid()) {
            validPairs.push_back(p);
        } else {
            unmatchedItems.push_back(p);
        }
    }

    result.pairsFound = validPairs.size();
    emitLog("Found " + std::to_string(result.pairsFound) + " Live Photo pairs to mux.");

    // Phase 2: Sequential Chunked Muxing (Low memory ceiling)
    size_t totalPairs = validPairs.size();
    size_t batchSize = (options.batchSize > 0) ? options.batchSize : 5;
    std::unordered_set<std::string> muxedOutputPaths;

    for (size_t i = 0; i < totalPairs; i += batchSize) {
        size_t currentChunkEnd = std::min(i + batchSize, totalPairs);

        for (size_t j = i; j < currentChunkEnd; ++j) {
            std::string outPath;
            bool success = muxPair(validPairs[j], options.outputDir, options, outPath);

            result.pairsProcessed++;
            if (success) {
                result.pairsSucceeded++;
                if (validPairs[j].isStarred) {
                    result.starredCount++;
                }
                result.outputFiles.push_back(outPath);
                muxedOutputPaths.insert(fs::absolute(outPath).string());
            } else {
                result.errors.push_back("Failed to mux pair: " + validPairs[j].photo.filename);
            }

            float pct = 30.0f + (static_cast<float>(result.pairsProcessed) / static_cast<float>(std::max<size_t>(totalPairs, 1))) * 60.0f;
            emitProgress("Muxed " + std::to_string(result.pairsProcessed) + " of " + std::to_string(totalPairs) + "...", pct);
        }
    }

    // Handle unmatched and pass-through files (move/copy to output if outputDir specified, or rename/copy starred items in-place)
    bool hasDistinctOutputDir = !options.outputDir.empty() && fs::absolute(options.outputDir) != fs::absolute(options.inputDir);
    if (hasDistinctOutputDir) {
        emitProgress("Processing pass-through and unmatched media...", 95.0f);
        fs::create_directories(options.outputDir);

        for (const auto& item : unmatchedItems) {
            std::string srcPath = !item.photo.path.empty() ? item.photo.path :
                                  (!item.video.path.empty() ? item.video.path : item.media.path);
            if (!srcPath.empty() && fs::exists(srcPath)) {
                std::string origFilename = fs::path(srcPath).filename().string();
                std::string targetFilename = item.isStarred ? applyStarredFilename(origFilename) : origFilename;
                fs::path dest;
                if (options.recurse && !options.inputDir.empty()) {
                    std::error_code ec;
                    fs::path relParent = fs::relative(fs::path(srcPath).parent_path(), options.inputDir, ec);
                    if (!ec && !relParent.empty() && relParent != ".") {
                        dest = fs::path(options.outputDir) / relParent / targetFilename;
                    } else {
                        dest = fs::path(options.outputDir) / targetFilename;
                    }
                } else {
                    dest = fs::path(options.outputDir) / targetFilename;
                }

                if (muxedOutputPaths.count(fs::absolute(dest).string()) > 0) {
                    continue; // Do not overwrite a freshly muxed Motion Photo with a pre-existing .MP copy
                }

                std::error_code ec;
                fs::create_directories(dest.parent_path(), ec);
                if (options.deleteOriginals) {
                    fs::rename(srcPath, dest, ec);
                } else {
                    fs::copy_file(srcPath, dest, fs::copy_options::overwrite_existing, ec);
                }
                if (!ec) {
                    if (!item.photo.path.empty()) result.unmatchedPhotosMoved++;
                    else if (!item.video.path.empty()) result.unmatchedVideosMoved++;
                    else result.passThroughMediaCopied++;
                    if (item.isStarred) result.starredCount++;
                    result.outputFiles.push_back(dest.string());
                    emitLog("Preserved media file at: " + dest.string());
                }
            }
        }
    } else if (!starredSet.empty()) {
        // In-place mode: ensure standalone starred media also receives the _starred suffix
        for (const auto& item : unmatchedItems) {
            if (!item.isStarred) continue;
            std::string srcPath = !item.photo.path.empty() ? item.photo.path :
                                  (!item.video.path.empty() ? item.video.path : item.media.path);
            if (srcPath.empty() || !fs::exists(srcPath)) continue;

            std::string origFilename = fs::path(srcPath).filename().string();
            std::string targetFilename = applyStarredFilename(origFilename);
            if (targetFilename == origFilename) {
                result.starredCount++;
                continue;
            }

            fs::path dest = fs::path(srcPath).parent_path() / targetFilename;
            std::error_code ec;
            if (options.deleteOriginals) {
                fs::rename(srcPath, dest, ec);
            } else {
                fs::copy_file(srcPath, dest, fs::copy_options::overwrite_existing, ec);
            }
            if (!ec) {
                result.starredCount++;
                result.outputFiles.push_back(dest.string());
                emitLog("Starred media saved at: " + dest.string());
            }
        }
    }

    auto endTime = std::chrono::high_resolution_clock::now();
    result.totalTimeMs = std::chrono::duration<double, std::milli>(endTime - startTime).count();

    emitProgress("Complete!", 100.0f);
    return result;
}

PipelineResult PhotoMuxer::processIndividualFiles(const PipelineOptions& options) {
    auto startTime = std::chrono::high_resolution_clock::now();
    PipelineResult result;

    std::unordered_set<std::string> starredSet = resolveStarredSet(options, result);
    if (!options.starredListPath.empty() && !result.errors.empty()) {
        return result;
    }

    FileItem photoItem = inspectFile(options.singlePhoto);
    FileItem videoItem = inspectFile(options.singleVideo);

    if (photoItem.type != FileType::Photo || videoItem.type != FileType::Video) {
        result.errors.push_back("Invalid single photo or video inputs provided.");
        return result;
    }

    if (!starredSet.empty()) {
        if (!photoItem.isStarred && starredSet.count(normalizeStarredStem(photoItem.filename)) > 0) {
            photoItem.isStarred = true;
        }
        if (!videoItem.isStarred && starredSet.count(normalizeStarredStem(videoItem.filename)) > 0) {
            videoItem.isStarred = true;
        }
    }

    emitProgress("Reading metadata for pair...", 20.0f);
    Metadata photoMeta;
    if (m_parser) {
        photoMeta = m_parser->extractMetadataSingle(options.singlePhoto);
    }

    LivePhotoPair pair;
    pair.photo = photoItem;
    pair.video = videoItem;
    pair.metadata = photoMeta;
    pair.isPair = true;
    pair.isStarred = photoItem.isStarred || videoItem.isStarred;

    result.pairsFound = 1;

    emitProgress("Muxing Motion Photo...", 60.0f);
    std::string outPath;
    std::string outDir = options.outputDir.empty() ? fs::path(options.singlePhoto).parent_path().string() : options.outputDir;

    if (muxPair(pair, outDir, options, outPath)) {
        result.pairsProcessed = 1;
        result.pairsSucceeded = 1;
        if (pair.isStarred) {
            result.starredCount = 1;
        }
        result.outputFiles.push_back(outPath);
    } else {
        result.errors.push_back("Failed to mux individual files.");
    }

    auto endTime = std::chrono::high_resolution_clock::now();
    result.totalTimeMs = std::chrono::duration<double, std::milli>(endTime - startTime).count();

    emitProgress("Complete!", 100.0f);
    return result;
}

PipelineResult PhotoMuxer::process(const PipelineOptions& options) {
    if (!options.singlePhoto.empty() && !options.singleVideo.empty()) {
        return processIndividualFiles(options);
    } else if (!options.inputDir.empty()) {
        return processDirectory(options);
    } else {
        PipelineResult res;
        res.errors.push_back("No input directory or photo/video pair specified.");
        return res;
    }
}

} // namespace livephotobridge
