#include "PhotoMuxer.hpp"
#include "JpegModifier.hpp"
#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <vector>

namespace fs = std::filesystem;

using namespace livephotobridge;

void testJpegModifierXmpConstruction() {
    std::cout << "[TEST] JpegModifier XMP generation..." << std::endl;
    std::string xmp = JpegModifier::buildGCameraXmp(4236630, 8595185);
    assert(xmp.find("<GCamera:MicroVideo>1</GCamera:MicroVideo>") != std::string::npos);
    assert(xmp.find("<GCamera:MicroVideoOffset>4236630</GCamera:MicroVideoOffset>") != std::string::npos);
    assert(xmp.find("<GCamera:MicroVideoPresentationTimestampUs>8595185</GCamera:MicroVideoPresentationTimestampUs>") != std::string::npos);
    assert(xmp.find("<GCamera:MotionPhoto>1</GCamera:MotionPhoto>") != std::string::npos);
    assert(xmp.find("<GCamera:MotionPhotoPresentationTimestampUs>8595185</GCamera:MotionPhotoPresentationTimestampUs>") != std::string::npos);
    assert(xmp.find("<Container:Directory>") != std::string::npos);
    assert(xmp.find("Item:Semantic='Primary'") != std::string::npos);
    assert(xmp.find("Item:Semantic='MotionPhoto'") != std::string::npos);
    std::cout << "  ✓ Passed" << std::endl;
}

void testJpegModifierMergesExistingXmpAndGainMap() {
    std::cout << "[TEST] JpegModifier merges pre-existing Apple XMP (no duplicate APP1) & detects GainMap..." << std::endl;

    const std::string xmpNs = std::string("http://ns.adobe.com/xap/1.0/", 28) + '\0';
    const std::string appleXmp =
        "<?xpacket begin='\xEF\xBB\xBF' id='W5M0MpCehiHzreSzNTczkc9d'?>"
        "<x:xmpmeta xmlns:x='adobe:ns:meta/'>"
        "<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>"
        "<rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/' xmp:CreatorTool='27.2.1'>"
        "<xmp:CreateDate>2026-11-20T13:34:51</xmp:CreateDate>"
        "</rdf:Description>"
        "</rdf:RDF>"
        "</x:xmpmeta>"
        "<?xpacket end='w'?>";

    uint16_t appleApp1Len = static_cast<uint16_t>(2 + xmpNs.size() + appleXmp.size());
    std::vector<uint8_t> jpeg;
    // Primary JPEG: SOI + JFIF APP0 + Apple XMP APP1 + SOS + scan data + EOI
    jpeg.insert(jpeg.end(), { 0xFF, 0xD8 });
    jpeg.insert(jpeg.end(), { 0xFF, 0xE0, 0x00, 0x07, 'J', 'F', 'I', 'F', 0x00 });
    jpeg.push_back(0xFF);
    jpeg.push_back(0xE1);
    jpeg.push_back(static_cast<uint8_t>((appleApp1Len >> 8) & 0xFF));
    jpeg.push_back(static_cast<uint8_t>(appleApp1Len & 0xFF));
    jpeg.insert(jpeg.end(), xmpNs.begin(), xmpNs.end());
    jpeg.insert(jpeg.end(), appleXmp.begin(), appleXmp.end());
    // Minimal SOS (len=4 -> 2 bytes header body) + 2 bytes entropy data (with escaped 0xFF 0x00) + Primary EOI
    jpeg.insert(jpeg.end(), { 0xFF, 0xDA, 0x00, 0x04, 0x00, 0x00, 0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD9 });

    // Trailing 10-byte HDR GainMap JPEG stream after Primary EOI
    std::vector<uint8_t> gainMap = { 0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xD9 };
    jpeg.insert(jpeg.end(), gainMap.begin(), gainMap.end());

    bool ok = JpegModifier::injectXmp(jpeg, 999999, 750000, true);
    assert(ok);

    // Count occurrences of standard XMP namespace header in entire buffer
    std::string raw(reinterpret_cast<const char*>(jpeg.data()), jpeg.size());
    size_t count = 0;
    size_t searchPos = 0;
    while ((searchPos = raw.find(xmpNs, searchPos)) != std::string::npos) {
        ++count;
        searchPos += xmpNs.size();
    }
    assert(count == 1); // Strictly ONE XMP APP1 segment!
    assert(raw.find("<GCamera:MotionPhoto>1</GCamera:MotionPhoto>") != std::string::npos);
    assert(raw.find("Item:Semantic='GainMap' Item:Length='10'") != std::string::npos);
    assert(raw.find("Item:Semantic='MotionPhoto' Item:Length='999999'") != std::string::npos);
    assert(raw.find("2026-11-20T13:34:51") != std::string::npos); // Preserved Apple XMP!
    assert(raw.find("<xmp:Label>Favorite</xmp:Label>") != std::string::npos);
    std::cout << "  ✓ Passed" << std::endl;
}

void testJpegModifierApp1Injection() {
    std::cout << "[TEST] JpegModifier APP1 injection into raw bytes..." << std::endl;
    // Minimal valid JPEG header: SOI (0xFF, 0xD8), DQT marker (0xFF, 0xDB)
    std::vector<uint8_t> jpegBytes = { 0xFF, 0xD8, 0xFF, 0xDB, 0x00, 0x04, 0x00, 0x00 };

    bool ok = JpegModifier::injectXmp(jpegBytes, 500000, 750000);
    assert(ok);
    assert(jpegBytes.size() > 100);
    // Byte 0, 1: SOI (0xFF, 0xD8)
    assert(jpegBytes[0] == 0xFF);
    assert(jpegBytes[1] == 0xD8);
    // Byte 2, 3: APP1 (0xFF, 0xE1)
    assert(jpegBytes[2] == 0xFF);
    assert(jpegBytes[3] == 0xE1);

    // Verify namespace header "http://ns.adobe.com/xap/1.0/\0" starts at index 6
    std::string nsHeader(reinterpret_cast<char*>(&jpegBytes[6]), 28);
    assert(nsHeader == "http://ns.adobe.com/xap/1.0/");
    assert(jpegBytes[6 + 28] == '\0');
    std::cout << "  ✓ Passed" << std::endl;
}

void testPairMatcherTier1Uuid() {
    std::cout << "[TEST] Pair matching Tier 1 (Apple ContentIdentifier UUID)..." << std::endl;
    PhotoMuxer muxer(nullptr, nullptr, nullptr);

    FileItem photo1;
    photo1.path = "/photos/IMG_0001.HEIC";
    photo1.stem = "IMG_0001";
    photo1.type = FileType::Photo;

    FileItem video1;
    video1.path = "/photos/IMG_0001.MOV";
    video1.stem = "IMG_0001";
    video1.type = FileType::Video;

    FileItem photo2;
    photo2.path = "/photos/subfolder/IMG_0001.HEIC"; // Duplicate name in subfolder!
    photo2.stem = "IMG_0001";
    photo2.type = FileType::Photo;

    FileItem video2;
    video2.path = "/photos/subfolder/IMG_0001.MOV";
    video2.stem = "IMG_0001";
    video2.type = FileType::Video;

    std::vector<FileItem> files = { photo1, video1, photo2, video2 };

    std::unordered_map<std::string, Metadata> metaMap;
    metaMap[photo1.path] = Metadata{"UUID-A", "2024:01:01 10:00:00", 0, 1};
    metaMap[video1.path] = Metadata{"UUID-A", "2024:01:01 10:00:00", 0, 1};
    metaMap[photo2.path] = Metadata{"UUID-B", "2024:06:01 12:00:00", 0, 1};
    metaMap[video2.path] = Metadata{"UUID-B", "2024:06:01 12:00:00", 0, 1};

    auto pairs = muxer.matchPairs(files, metaMap);
    assert(pairs.size() == 2);
    assert(pairs[0].isValid());
    assert(pairs[1].isValid());
    assert(pairs[0].metadata.contentIdentifier == "UUID-A");
    assert(pairs[1].metadata.contentIdentifier == "UUID-B");
    std::cout << "  ✓ Passed (Nested folder duplicate filenames resolved cleanly via UUID)" << std::endl;
}

void testPairMatcherTier2DateStemFallback() {
    std::cout << "[TEST] Pair matching Tier 2 (CreateDate + Stem pattern fallback)..." << std::endl;
    PhotoMuxer muxer(nullptr, nullptr, nullptr);

    FileItem photo;
    photo.path = "/photos/IMG_2020.JPG";
    photo.stem = "IMG_2020";
    photo.type = FileType::Photo;

    FileItem video;
    video.path = "/photos/IMG_2020.MOV";
    video.stem = "IMG_2020";
    video.type = FileType::Video;

    std::vector<FileItem> files = { photo, video };

    // Missing UUID, but identical create date
    std::unordered_map<std::string, Metadata> metaMap;
    metaMap[photo.path] = Metadata{"", "2023:08:15 14:30:22", 0, 1};
    metaMap[video.path] = Metadata{"", "2023:08:15 14:30:22", 0, 1};

    auto pairs = muxer.matchPairs(files, metaMap);
    assert(pairs.size() == 1);
    assert(pairs[0].isValid());
    assert(pairs[0].photo.path == photo.path);
    assert(pairs[0].video.path == video.path);
    std::cout << "  ✓ Passed" << std::endl;
}

void testJpegModifierStarredXmp() {
    std::cout << "[TEST] JpegModifier starred Favorite XMP generation..." << std::endl;
    std::string unstarred = JpegModifier::buildGCameraXmp(1234, 5678, false);
    assert(unstarred.find("<xmp:Rating>") == std::string::npos);
    assert(unstarred.find("<xmp:Label>") == std::string::npos);

    std::string starred = JpegModifier::buildGCameraXmp(1234, 5678, true);
    assert(starred.find("<xmp:Rating>5</xmp:Rating>") != std::string::npos);
    assert(starred.find("<xmp:Label>Favorite</xmp:Label>") != std::string::npos);
    assert(starred.find("<rdf:li>Favorite</rdf:li>") != std::string::npos);
    assert(starred.find("<rdf:li>Starred</rdf:li>") != std::string::npos);
    std::cout << "  ✓ Passed" << std::endl;
}

void testFileFiltering() {
    std::cout << "[TEST] File inspection and junk filtering..." << std::endl;
    // System junk files
    FileItem dsStore = PhotoMuxer::inspectFile("/some/dir/.DS_Store");
    assert(dsStore.type == FileType::Unknown);

    FileItem appleDouble = PhotoMuxer::inspectFile("/some/dir/._IMG_1234.HEIC");
    assert(appleDouble.type == FileType::Unknown);

    FileItem thumbsDb = PhotoMuxer::inspectFile("/some/dir/Thumbs.db");
    assert(thumbsDb.type == FileType::Unknown);

    FileItem textFile = PhotoMuxer::inspectFile("/some/dir/notes.txt");
    assert(textFile.type == FileType::Unknown);

    // Starred photo
    FileItem starredPhoto = PhotoMuxer::inspectFile("/some/dir/IMG_3971_starred.HEIC");
    assert(starredPhoto.type == FileType::Photo);
    assert(starredPhoto.format == FileFormat::HEIC);
    assert(starredPhoto.isStarred == true);

    // Standalone pass-through media
    FileItem png = PhotoMuxer::inspectFile("/some/dir/screenshot.png");
    assert(png.type == FileType::Media);
    assert(png.format == FileFormat::PNG);

    // Existing Motion Photo
    FileItem existingMp = PhotoMuxer::inspectFile("/some/dir/IMG_5555.MP.JPG");
    assert(existingMp.type == FileType::Media);

    std::cout << "  ✓ Passed" << std::endl;
}

void testPairMatcherStarredAndPassThrough() {
    std::cout << "[TEST] Pair matching with _starred flag and pass-through media..." << std::endl;
    PhotoMuxer muxer(nullptr, nullptr, nullptr);

    FileItem photo = PhotoMuxer::inspectFile("/photos/IMG_3971_starred.HEIC");
    FileItem video = PhotoMuxer::inspectFile("/photos/IMG_3971_starred.MOV");
    FileItem png = PhotoMuxer::inspectFile("/photos/graphic.png");

    std::vector<FileItem> files = { photo, video, png };
    std::unordered_map<std::string, Metadata> metaMap;
    metaMap[photo.path] = Metadata{"STARRED-UUID", "2024:02:01 12:00:00", 0, 1};
    metaMap[video.path] = Metadata{"STARRED-UUID", "2024:02:01 12:00:00", 0, 1};

    auto pairs = muxer.matchPairs(files, metaMap);
    assert(pairs.size() == 2); // 1 Live Photo pair + 1 pass-through PNG

    // First pair is valid live photo
    assert(pairs[0].isValid());
    assert(pairs[0].isStarred);
    assert(pairs[0].photo.stem == "IMG_3971_starred");

    // Second is pass-through PNG
    assert(!pairs[1].isPair);
    assert(pairs[1].media.filename == "graphic.png");

    std::cout << "  ✓ Passed" << std::endl;
}

void testStarredListParsingAndNormalization() {
    std::cout << "[TEST] Starred list JSON/text parsing and filename renaming..." << std::endl;

    assert(PhotoMuxer::normalizeStarredStem("IMG_5454") == "IMG_5454");
    assert(PhotoMuxer::normalizeStarredStem("IMG_5454_starred") == "IMG_5454");
    assert(PhotoMuxer::normalizeStarredStem("IMG_5671 Copy_starred") == "IMG_5671");
    assert(PhotoMuxer::normalizeStarredStem("folder/img_5454_starred.HEIC") == "IMG_5454");
    assert(PhotoMuxer::normalizeStarredStem("IMG_5454.MP.JPG") == "IMG_5454");

    assert(PhotoMuxer::applyStarredStem("IMG_5454") == "IMG_5454_starred");
    assert(PhotoMuxer::applyStarredStem("IMG_5454_starred") == "IMG_5454_starred");
    assert(PhotoMuxer::applyStarredFilename("IMG_5454.HEIC") == "IMG_5454_starred.HEIC");
    assert(PhotoMuxer::applyStarredFilename("IMG_5454_starred.HEIC") == "IMG_5454_starred.HEIC");
    assert(PhotoMuxer::applyStarredFilename("IMG_5454.MP.HEIC") == "IMG_5454_starred.MP.HEIC");

    // JSON object format {"starred": [...]}
    auto jsonObjSet = PhotoMuxer::parseStarredListContent(R"({
        "starred": ["IMG_5454", "IMG_6475_starred", "album/IMG_3009.HEIC"]
    })");
    assert(jsonObjSet.size() == 3);
    assert(jsonObjSet.count("IMG_5454") == 1);
    assert(jsonObjSet.count("IMG_6475") == 1);
    assert(jsonObjSet.count("IMG_3009") == 1);

    // JSON array format
    auto jsonArrSet = PhotoMuxer::parseStarredListContent(R"(["img_1001", "IMG_1002.mov"])");
    assert(jsonArrSet.size() == 2);
    assert(jsonArrSet.count("IMG_1001") == 1);
    assert(jsonArrSet.count("IMG_1002") == 1);

    // Plain text / CSV fallback
    auto txtSet = PhotoMuxer::parseStarredListContent("# Favorites\nIMG_5454_starred\nIMG_6475, IMG_6468.jpg\n");
    assert(txtSet.size() == 3);
    assert(txtSet.count("IMG_5454") == 1);
    assert(txtSet.count("IMG_6475") == 1);
    assert(txtSet.count("IMG_6468") == 1);

    std::cout << "  ✓ Passed" << std::endl;
}

void testStarredListPipelineEndToEnd() {
    std::cout << "[TEST] End-to-end pipeline with starred_photos.json..." << std::endl;

    fs::path tempRoot = fs::temp_directory_path() / "livephotobridge_starred_test";
    std::error_code ec;
    fs::remove_all(tempRoot, ec);
    fs::path inDir = tempRoot / "in";
    fs::path outDir = tempRoot / "out";
    fs::create_directories(inDir);
    fs::create_directories(outDir);

    auto writeBytes = [](const fs::path& p, const std::vector<uint8_t>& bytes) {
        std::ofstream f(p, std::ios::binary);
        f.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    };

    // Minimal valid JPEG + fake MOV bytes + PNG bytes
    std::vector<uint8_t> minJpeg = { 0xFF, 0xD8, 0xFF, 0xDB, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xD9 };
    std::vector<uint8_t> minMov = { 0x00, 0x00, 0x00, 0x08, 'f', 't', 'y', 'p' };
    std::vector<uint8_t> minPng = { 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A };

    writeBytes(inDir / "IMG_5454.JPG", minJpeg);
    writeBytes(inDir / "IMG_5454.MOV", minMov);
    writeBytes(inDir / "IMG_1111.JPG", minJpeg);
    writeBytes(inDir / "IMG_1111.MOV", minMov);
    writeBytes(inDir / "IMG_6475.PNG", minPng);

    fs::path starredJsonPath = tempRoot / "starred_photos.json";
    {
        std::ofstream sf(starredJsonPath);
        sf << "{\n  \"starred\": [\"IMG_5454\", \"IMG_6475\"]\n}\n";
    }

    auto jpegMod = std::make_shared<JpegModifier>();
    PhotoMuxer muxer(nullptr, jpegMod, nullptr);

    PipelineOptions opts;
    opts.inputDir = inDir.string();
    opts.outputDir = outDir.string();
    opts.starredListPath = starredJsonPath.string();

    PipelineResult res = muxer.process(opts);
    assert(res.errors.empty());
    assert(res.pairsSucceeded == 2);
    assert(res.passThroughMediaCopied == 1);
    assert(res.starredCount == 2);

    assert(fs::exists(outDir / "IMG_5454_starred.MP.JPG"));
    assert(!fs::exists(outDir / "IMG_5454.MP.JPG"));
    assert(fs::exists(outDir / "IMG_1111.MP.JPG"));
    assert(fs::exists(outDir / "IMG_6475_starred.PNG"));

    // Verify Favorite XMP tag was injected into starred Motion Photo only
    auto readStr = [](const fs::path& p) {
        std::ifstream f(p, std::ios::binary);
        return std::string((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    };
    std::string starredMpBytes = readStr(outDir / "IMG_5454_starred.MP.JPG");
    std::string normalMpBytes = readStr(outDir / "IMG_1111.MP.JPG");
    assert(starredMpBytes.find("<xmp:Label>Favorite</xmp:Label>") != std::string::npos);
    assert(normalMpBytes.find("<xmp:Label>Favorite</xmp:Label>") == std::string::npos);

    fs::remove_all(tempRoot, ec);
    std::cout << "  ✓ Passed" << std::endl;
}

int main() {
    std::cout << "\n=== Running LivePhotoBridge Core Tests ===\n" << std::endl;
    testJpegModifierXmpConstruction();
    testJpegModifierStarredXmp();
    testJpegModifierApp1Injection();
    testJpegModifierMergesExistingXmpAndGainMap();
    testFileFiltering();
    testPairMatcherTier1Uuid();
    testPairMatcherTier2DateStemFallback();
    testPairMatcherStarredAndPassThrough();
    testStarredListParsingAndNormalization();
    testStarredListPipelineEndToEnd();
    std::cout << "\n=== ALL CORE TESTS PASSED! ===\n" << std::endl;
    return 0;
}
