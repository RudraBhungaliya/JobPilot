import fs from "node:fs/promises";
import path from "node:path";
import logger from "../../core/logger/logger.js";

class ResumeExtractor {
  async extract(filePath: string, originalName?: string): Promise<string> {
    const extension = path.extname(originalName || filePath).toLowerCase();

    if (extension === ".pdf") return this.extractPdf(await fs.readFile(filePath));

    if (extension === ".docx" || extension === ".doc") {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer: await fs.readFile(filePath) });
      return result.value.trim();
    }

    if (extension === ".txt" || extension === ".md" || extension === "") {
      return (await fs.readFile(filePath, "utf8")).trim();
    }

    throw new Error(`Unsupported resume format: ${extension}`);
  }

  private async extractPdf(buffer: Buffer): Promise<string> {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: buffer });
    try {
      // The default page marker ("-- 1 of 2 --") would end up inside the last entry of a page.
      const { text } = await parser.getText({ pageJoiner: "" });
      if (!text.trim()) return "";
      const links = await this.pdfLinks(parser, text);
      return [text.trim(), ...(links.length > 0 ? ["", "Links", ...links] : [])].join("\n");
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  /** Resumes often show only "GitHub" or "LinkedIn"; the address is then only in the link itself. */
  private async pdfLinks(parser: InstanceType<typeof import("pdf-parse").PDFParse>, text: string): Promise<string[]> {
    try {
      const info = await parser.getInfo({ parsePageInfo: true });
      const urls = info.pages.flatMap((page) => page.links.map((link) => link.url.trim()));
      return [...new Set(urls)].filter((url) => /^https?:\/\//i.test(url) && !text.includes(url));
    } catch (error) {
      logger.debug("Resume links could not be read", { error: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }
}

export default new ResumeExtractor();
