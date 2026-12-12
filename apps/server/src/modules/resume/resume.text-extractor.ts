import path from "node:path";
import resumeExtractor from "./resume.extractor.js";

class ResumeTextExtractor {
    async extract(filePath: string, originalName?: string): Promise<string> {
        return resumeExtractor.extract(filePath, originalName || path.basename(filePath));
    }
}

export default new ResumeTextExtractor();
