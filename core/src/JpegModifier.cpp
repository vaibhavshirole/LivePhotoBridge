#include "JpegModifier.hpp"
#include <fstream>
#include <sstream>
#include <iostream>
#include <regex>
#include <cstring>

namespace livephotobridge {

namespace {

std::string extractExistingRdfInner(const std::string& existingXmpXml) {
    if (existingXmpXml.empty()) return "";

    std::regex rdfOpenRe("<rdf:RDF\\b[^>]*>", std::regex::icase);
    std::smatch openMatch;
    if (!std::regex_search(existingXmpXml, openMatch, rdfOpenRe)) {
        return "";
    }
    size_t startIdx = static_cast<size_t>(openMatch.position(0) + openMatch.length(0));
    size_t endIdx = existingXmpXml.rfind("</rdf:RDF>");
    if (endIdx == std::string::npos || endIdx <= startIdx) {
        return "";
    }

    std::string inner = existingXmpXml.substr(startIdx, endIdx - startIdx);

    // Strip any pre-existing GCamera / Container MotionPhoto tags if re-muxing
    inner = std::regex_replace(inner, std::regex("<(?:GCamera|Camera):[^>]*>[\\s\\S]*?</(?:GCamera|Camera):[^>]*>", std::regex::icase), "");
    inner = std::regex_replace(inner, std::regex("<(?:GCamera|Camera):[^>]*/>", std::regex::icase), "");
    inner = std::regex_replace(inner, std::regex("\\s+(?:GCamera|Camera):[A-Za-z0-9_]+=(?:\"[^\"]*\"|'[^']*')", std::regex::icase), "");
    inner = std::regex_replace(inner, std::regex("<(?:GContainer|Container):Directory\\b[\\s\\S]*?</(?:GContainer|Container):Directory>", std::regex::icase), "");
    inner = std::regex_replace(inner, std::regex("<rdf:Description\\b[^>]*>\\s*</rdf:Description>", std::regex::icase), "");

    const char* ws = " \t\r\n";
    size_t first = inner.find_first_not_of(ws);
    if (first == std::string::npos) return "";
    size_t last = inner.find_last_not_of(ws);
    return inner.substr(first, last - first + 1);
}

struct JpegPrimaryInspection {
    size_t insertPos = 2;
    std::vector<std::pair<size_t, size_t>> xmpRanges;
    std::string existingXmpXml;
    uint64_t gainMapLength = 0;
};

JpegPrimaryInspection inspectPrimaryJpeg(const std::vector<uint8_t>& jpegBytes) {
    JpegPrimaryInspection info;
    if (jpegBytes.size() < 4 || jpegBytes[0] != 0xFF || jpegBytes[1] != 0xD8) {
        return info;
    }

    constexpr const char* XMP_NS = "http://ns.adobe.com/xap/1.0/";
    constexpr size_t XMP_NS_WITH_NULL = 29;
    size_t primaryEnd = jpegBytes.size();
    size_t pos = 2;

    while (pos + 1 < jpegBytes.size()) {
        if (jpegBytes[pos] != 0xFF) {
            ++pos;
            continue;
        }
        while (pos + 1 < jpegBytes.size() && jpegBytes[pos + 1] == 0xFF) {
            ++pos;
        }
        if (pos + 1 >= jpegBytes.size()) break;

        uint8_t marker = jpegBytes[pos + 1];
        if (marker == 0xD9) {
            primaryEnd = pos + 2;
            break;
        }
        if (marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01) {
            pos += 2;
            continue;
        }
        if (pos + 4 > jpegBytes.size()) break;

        uint16_t segLen = static_cast<uint16_t>((static_cast<uint16_t>(jpegBytes[pos + 2]) << 8) | jpegBytes[pos + 3]);
        if (segLen < 2 || pos + 2 + segLen > jpegBytes.size()) break;

        if (marker == 0xDA) {
            // Skip SOS header, then scan entropy data until unescaped non-restart marker
            pos += 2 + segLen;
            while (pos + 1 < jpegBytes.size()) {
                if (jpegBytes[pos] == 0xFF) {
                    uint8_t next = jpegBytes[pos + 1];
                    if (next == 0x00 || (next >= 0xD0 && next <= 0xD7)) {
                        pos += 2;
                        continue;
                    }
                    if (next == 0xFF) {
                        pos += 1;
                        continue;
                    }
                    break;
                }
                ++pos;
            }
            continue;
        }

        size_t segEnd = pos + 2 + segLen;
        if (marker == 0xE0) {
            info.insertPos = segEnd;
        } else if (marker == 0xE1) {
            if (segLen >= 8 && std::memcmp(&jpegBytes[pos + 4], "Exif\0", 5) == 0) {
                info.insertPos = segEnd;
            } else if (segLen > 2 + XMP_NS_WITH_NULL &&
                       std::memcmp(&jpegBytes[pos + 4], XMP_NS, XMP_NS_WITH_NULL) == 0) {
                info.xmpRanges.emplace_back(pos, segEnd);
                size_t xmlStart = pos + 4 + XMP_NS_WITH_NULL;
                info.existingXmpXml.assign(
                    reinterpret_cast<const char*>(&jpegBytes[xmlStart]),
                    segEnd - xmlStart
                );
            }
        }
        pos = segEnd;
    }

    if (primaryEnd + 2 < jpegBytes.size() &&
        jpegBytes[primaryEnd] == 0xFF &&
        jpegBytes[primaryEnd + 1] == 0xD8) {
        info.gainMapLength = static_cast<uint64_t>(jpegBytes.size() - primaryEnd);
    }

    return info;
}

} // anonymous namespace

std::string JpegModifier::buildGCameraXmp(uint64_t videoOffset,
                                          int64_t presentationTimestampUs,
                                          bool isStarred,
                                          uint64_t gainMapLength,
                                          const std::string& existingXmpXml,
                                          const std::string& videoMime) {
    std::string existingRdfInner = extractExistingRdfInner(existingXmpXml);
    bool hasExistingGainMap = !existingRdfInner.empty() &&
        (existingRdfInner.find("Semantic=\"GainMap\"") != std::string::npos ||
         existingRdfInner.find("Semantic='GainMap'") != std::string::npos);

    std::ostringstream ss;
    ss << "<?xpacket begin='\xEF\xBB\xBF' id='W5M0MpCehiHzreSzNTczkc9d'?>\n"
       << "<x:xmpmeta xmlns:x='adobe:ns:meta/'>\n"
       << "<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'\n"
       << "         xmlns:xmp='http://ns.adobe.com/xap/1.0/'\n"
       << "         xmlns:dc='http://purl.org/dc/elements/1.1/'\n"
       << "         xmlns:GCamera='http://ns.google.com/photos/1.0/camera/'\n"
       << "         xmlns:Container='http://ns.google.com/photos/1.0/container/'\n"
       << "         xmlns:Item='http://ns.google.com/photos/1.0/container/item/'>\n"
       << " <rdf:Description rdf:about=''>\n"
       << "  <GCamera:MicroVideo>1</GCamera:MicroVideo>\n"
       << "  <GCamera:MicroVideoOffset>" << videoOffset << "</GCamera:MicroVideoOffset>\n"
       << "  <GCamera:MicroVideoPresentationTimestampUs>" << presentationTimestampUs << "</GCamera:MicroVideoPresentationTimestampUs>\n"
       << "  <GCamera:MicroVideoVersion>1</GCamera:MicroVideoVersion>\n"
       << "  <GCamera:MotionPhoto>1</GCamera:MotionPhoto>\n"
       << "  <GCamera:MotionPhotoPresentationTimestampUs>" << presentationTimestampUs << "</GCamera:MotionPhotoPresentationTimestampUs>\n"
       << "  <GCamera:MotionPhotoVersion>1</GCamera:MotionPhotoVersion>\n"
       << "  <Container:Directory>\n"
       << "   <rdf:Seq>\n"
       << "    <rdf:li rdf:parseType='Resource'>\n"
       << "     <Container:Item Item:Mime='image/jpeg' Item:Semantic='Primary' Item:Length='0' Item:Padding='0'/>\n"
       << "    </rdf:li>\n";
    if (gainMapLength > 0 && !hasExistingGainMap) {
        ss << "    <rdf:li rdf:parseType='Resource'>\n"
           << "     <Container:Item Item:Mime='image/jpeg' Item:Semantic='GainMap' Item:Length='" << gainMapLength << "' Item:Padding='0'/>\n"
           << "    </rdf:li>\n";
    }
    ss << "    <rdf:li rdf:parseType='Resource'>\n"
       << "     <Container:Item Item:Mime='" << videoMime << "' Item:Semantic='MotionPhoto' Item:Length='" << videoOffset << "' Item:Padding='0'/>\n"
       << "    </rdf:li>\n"
       << "   </rdf:Seq>\n"
       << "  </Container:Directory>\n";
    if (isStarred) {
        ss << "  <xmp:Rating>5</xmp:Rating>\n"
           << "  <xmp:Label>Favorite</xmp:Label>\n"
           << "  <dc:subject>\n"
           << "   <rdf:Bag>\n"
           << "    <rdf:li>Favorite</rdf:li>\n"
           << "    <rdf:li>Starred</rdf:li>\n"
           << "   </rdf:Bag>\n"
           << "  </dc:subject>\n";
    }
    ss << " </rdf:Description>\n";
    if (!existingRdfInner.empty()) {
        ss << " " << existingRdfInner << "\n";
    }
    ss << "</rdf:RDF>\n"
       << "</x:xmpmeta>\n"
       << "<?xpacket end='w'?>";
    return ss.str();
}

bool JpegModifier::injectXmp(std::vector<uint8_t>& jpegBytes,
                             uint64_t videoOffset,
                             int64_t presentationTimestampUs,
                             bool isStarred) {
    // Validate JPEG Start of Image (SOI): 0xFF, 0xD8
    if (jpegBytes.size() < 4 || jpegBytes[0] != 0xFF || jpegBytes[1] != 0xD8) {
        return false;
    }

    JpegPrimaryInspection info = inspectPrimaryJpeg(jpegBytes);
    std::string xmpXml = buildGCameraXmp(
        videoOffset,
        presentationTimestampUs,
        isStarred,
        info.gainMapLength,
        info.existingXmpXml
    );

    const char* xmpHeader = "http://ns.adobe.com/xap/1.0/";
    constexpr size_t headerLenWithNull = 29;

    size_t payloadSize = headerLenWithNull + xmpXml.size();
    size_t app1Length = 2 + payloadSize;
    if (app1Length > 65535) {
        // Fallback without merged XMP if source XMP was anomalously huge
        xmpXml = buildGCameraXmp(videoOffset, presentationTimestampUs, isStarred, info.gainMapLength);
        payloadSize = headerLenWithNull + xmpXml.size();
        app1Length = 2 + payloadSize;
        if (app1Length > 65535) return false;
    }

    std::vector<uint8_t> app1Segment;
    app1Segment.reserve(4 + payloadSize);
    app1Segment.push_back(0xFF);
    app1Segment.push_back(0xE1);
    app1Segment.push_back(static_cast<uint8_t>((app1Length >> 8) & 0xFF));
    app1Segment.push_back(static_cast<uint8_t>(app1Length & 0xFF));
    app1Segment.insert(app1Segment.end(), xmpHeader, xmpHeader + headerLenWithNull);
    app1Segment.insert(app1Segment.end(), xmpXml.begin(), xmpXml.end());

    if (!info.xmpRanges.empty()) {
        std::vector<uint8_t> rebuilt;
        rebuilt.reserve(jpegBytes.size() + app1Segment.size());
        size_t cursor = 0;
        for (size_t i = 0; i < info.xmpRanges.size(); ++i) {
            auto [start, end] = info.xmpRanges[i];
            if (start > cursor) {
                rebuilt.insert(rebuilt.end(), jpegBytes.begin() + static_cast<std::ptrdiff_t>(cursor),
                               jpegBytes.begin() + static_cast<std::ptrdiff_t>(start));
            }
            if (i == 0) {
                rebuilt.insert(rebuilt.end(), app1Segment.begin(), app1Segment.end());
            }
            cursor = end;
        }
        if (cursor < jpegBytes.size()) {
            rebuilt.insert(rebuilt.end(), jpegBytes.begin() + static_cast<std::ptrdiff_t>(cursor), jpegBytes.end());
        }
        jpegBytes = std::move(rebuilt);
    } else {
        size_t pos = (info.insertPos <= jpegBytes.size()) ? info.insertPos : 2;
        jpegBytes.insert(jpegBytes.begin() + static_cast<std::ptrdiff_t>(pos), app1Segment.begin(), app1Segment.end());
    }
    return true;
}

bool JpegModifier::addXmpData(const std::string& targetPhotoPath,
                              uint64_t videoOffset,
                              int64_t presentationTimestampUs,
                              bool isStarred) {
    std::ifstream inFile(targetPhotoPath, std::ios::binary | std::ios::ate);
    if (!inFile.is_open()) {
        return false;
    }

    std::streamsize fileSize = inFile.tellg();
    inFile.seekg(0, std::ios::beg);

    std::vector<uint8_t> buffer(static_cast<size_t>(fileSize));
    if (!inFile.read(reinterpret_cast<char*>(buffer.data()), fileSize)) {
        return false;
    }
    inFile.close();

    if (!injectXmp(buffer, videoOffset, presentationTimestampUs, isStarred)) {
        return false;
    }

    std::ofstream outFile(targetPhotoPath, std::ios::binary | std::ios::trunc);
    if (!outFile.is_open()) {
        return false;
    }

    outFile.write(reinterpret_cast<const char*>(buffer.data()), static_cast<std::streamsize>(buffer.size()));
    return outFile.good();
}

} // namespace livephotobridge
