import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../core/errors/AppError.js";
import geminiProvider from "../../core/llm/gemini.provider.js";
import logger from "../../core/logger/logger.js";
import { joinSpacedLetters, readPage } from "./resume.layout.js";

export const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
/** A page with less text than this is a picture of a resume. */
const MIN_TEXT = 40;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (value: string) => value.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) =>
  name.startsWith("#") ? String.fromCodePoint(/^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))) : ENTITIES[name] ?? whole);

class ResumeExtractor {
  async extract(filePath: string, originalName?: string): Promise<string> {
    // Some PDFs contain null characters, which PostgreSQL does not store.
    return (await this.read(filePath, originalName)).replaceAll("\0", "").trim();
  }

  private async read(filePath: string, originalName?: string): Promise<string> {
    const extension = path.extname(originalName || filePath).toLowerCase();

    if (extension === ".pdf") return this.extractPdf(await fs.readFile(filePath));
    if (extension === ".docx") return this.extractDocx(await fs.readFile(filePath));
    if (extension === ".doc") throw new AppError("Old Word files (.doc) cannot be read. Save it as a PDF or DOCX file and upload that.", 422, "RESUME_UNREADABLE");
    if (IMAGE_TYPES[extension]) return this.readPicture(await fs.readFile(filePath), IMAGE_TYPES[extension]);

    if (extension === ".txt" || extension === ".md" || extension === "") {
      return (await fs.readFile(filePath, "utf8")).trim();
    }

    throw new AppError(`${extension} files cannot be read. Upload a PDF, DOCX, TXT or image file.`, 422, "RESUME_UNREADABLE");
  }

  private async extractPdf(buffer: Buffer): Promise<string> {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: new Uint8Array(buffer), verbosity: 0, isEvalSupported: false });
    const lines: string[] = [];
    const urls = new Set<string>();
    try {
      const document = await loading.promise.catch((error: Error) => {
        throw new AppError(error.name === "PasswordException" ? "This PDF is protected with a password. Upload a copy without one." : "This PDF is damaged and could not be opened.", 422, "RESUME_UNREADABLE");
      });
      for (let number = 1; number <= document.numPages; number++) {
        const page = await document.getPage(number);
        const { width, height } = page.getViewport({ scale: 1 });
        const { items } = await page.getTextContent();
        const placed = items.flatMap((item) => ("str" in item ? [{
          text: item.str, x: item.transform[4] as number, y: item.transform[5] as number, width: item.width,
          height: item.height || Math.hypot(item.transform[2] as number, item.transform[3] as number),
        }] : []));
        lines.push(...readPage(placed, { width, height, isFirst: number === 1 }));
        // Resumes often show only "GitHub" or "LinkedIn"; the address is then only in the link itself.
        for (const link of await page.getAnnotations().catch(() => [])) if (typeof link.url === "string") urls.add(link.url.trim());
      }
    } finally {
      await loading.destroy().catch(() => {});
    }
    const text = lines.map(joinSpacedLetters).join("\n").trim();
    if (text.replace(/\s/g, "").length < MIN_TEXT) return this.readPicture(buffer, "application/pdf");
    return this.withLinks(text, [...urls]);
  }

  private async extractDocx(buffer: Buffer): Promise<string> {
    const { default: mammoth } = await import("mammoth");
    const { value: html } = await mammoth.convertToHtml({ buffer }, { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) }).catch(() => {
      throw new AppError("This Word file is damaged and could not be opened.", 422, "RESUME_UNREADABLE");
    });
    const urls = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((match) => decode(match[1]!));
    const text = decode(html
      // The cells of a table row belong on one line.
      .replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g, (_, cell: string) => `${cell.replace(/<\/(?:p|li|h\d)>|<br ?\/?>/g, " ").trim()}\t`)
      .replace(/<li[^>]*>/g, "\n• ")
      .replace(/<\/(?:p|li|h\d|tr)>|<br ?\/?>/g, "\n")
      .replace(/<[^>]+>/g, ""));
    const lines = text.split("\n").map((line) => joinSpacedLetters(line.trim().replace(/\s*\t\s*/g, "\t")));
    return this.withLinks(lines.filter(Boolean).join("\n"), urls);
  }

  private withLinks(text: string, urls: string[]): string {
    const hidden = [...new Set(urls)].filter((url) => /^https?:\/\//i.test(url) && !text.includes(url));
    return [text, ...(text && hidden.length > 0 ? ["", "Links", ...hidden] : [])].join("\n");
  }

  /** A scan or a photo has no text of its own, so the language model reads it. */
  private async readPicture(buffer: Buffer, mimeType: string): Promise<string> {
    if (!geminiProvider.isConfigured()) {
      throw new AppError("This file is a scan or a picture. Set GEMINI_API_KEY to read those, or upload a PDF with selectable text.", 422, "RESUME_UNREADABLE");
    }
    try {
      return await geminiProvider.transcribe(buffer, mimeType);
    } catch (error) {
      logger.warn("Scanned resume could not be read", { error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      throw new AppError("This file is a scan or a picture, and reading it did not work this time. Try again, or upload a PDF with selectable text.", 422, "RESUME_UNREADABLE");
    }
  }
}

export default new ResumeExtractor();
