import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import resumeParserService from "../modules/resume/resume-parser.service.js";
import resumeExtractor from "../modules/resume/resume.extractor.js";
import resumeTextExtractor from "../modules/resume/resume.text-extractor.js";
import crawlerParserService from "../modules/crawler/parser.service.js";
import pageFetcherService from "../modules/crawler/page-fetcher.service.js";
import browserPool from "../modules/browser/browser.manager.js";
import tailoringService from "../modules/ai/tailoring.service.js";
import providerFactory from "../core/llm/provider.factory.js";
import { prisma } from "@jobpilot/database";

/**
 * Generates a minimal valid single-page PDF containing readable ASCII text
 * so pdf-parse v2 PDFParse extracts real text (and never binary %PDF bytes).
 */
function buildMinimalPdfBuffer(textLines: string[]): Buffer {
  const escapedOps = textLines
    .map((line, i) => {
      const safe = line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      return i === 0 ? `(${safe}) Tj` : `0 -18 Td (${safe}) Tj`;
    })
    .join("\n");

  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n${escapedOps}\nET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

test("Parsing & Module Integration Suite", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "jobpilot-parse-"));
  const ts = Date.now();
  const userId = `usr_parse_${ts}`;

  t.after(async () => {
    await browserPool.closeAll();
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    await prisma.profileSkill.deleteMany({ where: { profile: { userId } } }).catch(() => {});
    await prisma.resume.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.profile.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  });

  await t.test("1. PDF parsing works with pdf-parse v2 on extensionless & .pdf paths", async () => {
    const pdfBuf = buildMinimalPdfBuffer([
      "Priya Nair",
      "Senior Backend Engineer",
      "Email: priya.nair@example.com",
      "Skills: TypeScript, Node.js, PostgreSQL, Docker",
    ]);

    const pdfPath = path.join(tmpDir, "candidate.pdf");
    const extensionlessPath = path.join(tmpDir, "ab12cd34ef56");
    await fs.writeFile(pdfPath, pdfBuf);
    await fs.writeFile(extensionlessPath, pdfBuf);

    const extracted1 = await resumeParserService.extractTextFromFile(pdfPath);
    assert.ok(extracted1.includes("Priya Nair"), `Expected name in PDF extract, got: ${extracted1}`);
    assert.ok(!extracted1.startsWith("%PDF-"), "Must extract readable text, not raw PDF binary header");

    // Simulate multer extensionless path with originalName
    const extracted2 = await resumeParserService.extractTextFromFile(extensionlessPath, "resume.pdf");
    assert.ok(extracted2.includes("TypeScript"), "Extensionless path with originalName must still extract PDF");

    const extracted3 = await resumeTextExtractor.extract(pdfPath);
    assert.ok(extracted3.includes("PostgreSQL"), "ResumeTextExtractor must support pdf-parse v2");

    const extracted4 = await resumeExtractor.extract(pdfPath);
    assert.ok(extracted4.includes("Senior Backend Engineer"));
  });

  await t.test("2. Deterministic resume parser extracts skills, experiences, educations, and links", async () => {
    const provider = providerFactory.getProvider();
    const origIsConfigured = provider.isConfigured;
    (provider as any).isConfigured = () => false;

    try {
      const sampleResume = `
Rohan Kulkarni
Senior Full Stack Engineer
Bengaluru, India
Email: rohan.kulkarni@example.com | Phone: +91 9876543210
GitHub: https://github.com/rohankulkarni | LinkedIn: https://linkedin.com/in/rohankulkarni | Portfolio: https://rohan.dev

Summary:
Full Stack Engineer with 5+ years of experience building distributed web systems with TypeScript and Node.js.

Work Experience:
Senior Full Stack Engineer | Razorpay (Bengaluru)
2022 - Present
- Built high-throughput settlement APIs in TypeScript, Node.js, PostgreSQL, and Redis.

Software Engineer at Swiggy
2020 - 2022
- Built real-time merchant dashboards in React and Next.js.

Technical Skills:
TypeScript, React, Next.js, Node.js, PostgreSQL, Redis, Docker, AWS

Education:
B.Tech in Computer Science - IIT Roorkee (2016 - 2020)
      `.trim();

      const parsed = await resumeParserService.parseText(sampleResume);

      assert.equal(parsed.firstName, "Rohan");
      assert.equal(parsed.lastName, "Kulkarni");
      assert.equal(parsed.email, "rohan.kulkarni@example.com");
      assert.equal(parsed.city, "Bengaluru");
      assert.equal(parsed.country, "India");
      assert.equal(parsed.yearsOfExperience, 5);
      assert.equal(parsed.currentTitle, "Senior Full Stack Engineer");
      assert.equal(parsed.currentCompany, "Razorpay");
      assert.ok(parsed.github?.includes("github.com/rohankulkarni"));
      assert.ok(parsed.linkedin?.includes("linkedin.com/in/rohankulkarni"));
      assert.ok(parsed.skills.some((s) => s.name.toLowerCase() === "typescript"));
      assert.ok(parsed.skills.some((s) => s.name.toLowerCase() === "postgresql"));
      assert.ok(parsed.experiences.length >= 2, "Must extract work experiences");
      assert.ok(parsed.educations.length >= 1, "Must extract education entries");
    } finally {
      (provider as any).isConfigured = origIsConfigured;
    }
  });

  await t.test("3. TailoringService reads ProfileSkill[] relation and candidate resume cleanly", async () => {
    await prisma.user.create({
      data: {
        id: userId,
        email: `parse_${ts}@example.com`,
        password: "hashedpassword",
        profile: {
          create: {
            firstName: "Rohan",
            lastName: "Kulkarni",
            email: `parse_${ts}@example.com`,
            phone: "+91 9876543210",
            currentTitle: "Senior Full Stack Engineer",
            yearsOfExperience: 5,
            skills: {
              create: [{ name: "TypeScript" }, { name: "Node.js" }, { name: "PostgreSQL" }],
            },
          },
        },
        resumes: {
          create: {
            id: `res_parse_${ts}`,
            title: "Rohan Resume",
            originalName: "rohan.pdf",
            fileUrl: "https://example.com/rohan.pdf",
            extractedText: "Rohan Kulkarni, TypeScript, Node.js, PostgreSQL backend engineer.",
            status: "READY",
          },
        },
      },
    });

    const provider = providerFactory.getProvider();
    const origIsConfigured = provider.isConfigured;
    const origGenJson = provider.generateJSON;
    (provider as any).isConfigured = () => true;
    let promptSeen = "";
    (provider as any).generateJSON = async (prompt: string) => {
      promptSeen = prompt;
      return {
        tailoredSummary: "Senior Full Stack Engineer with 5 years in TypeScript and Node.js.",
        relevantSkills: ["TypeScript", "Node.js", "PostgreSQL"],
        tailoredBullets: ["Designed TypeScript microservices."],
        questionAnswers: {},
        confidence: "HIGH",
      };
    };

    try {
      const tailored = await tailoringService.tailorForJob({
        userId,
        jobId: "job-tailor-test",
        resumeId: `res_parse_${ts}`,
        jobTitle: "Backend Engineer",
        companyName: "Razorpay",
        jobDescription: "TypeScript and PostgreSQL role",
      });

      assert.equal(tailored.confidence, "HIGH");
      assert.ok(promptSeen.includes("TypeScript"));
      assert.ok(promptSeen.includes("Node.js"));
    } finally {
      (provider as any).isConfigured = origIsConfigured;
      (provider as any).generateJSON = origGenJson;
    }
  });

  await t.test("4. Crawler PageFetcher blocks SSRF/local URLs and ParserService extracts ATS HTML", async () => {
    await assert.rejects(
      async () => pageFetcherService.fetch("http://127.0.0.1:8000/secret"),
      /Only public external job URLs can be fetched/,
    );
    await assert.rejects(
      async () => pageFetcherService.fetch("http://169.254.169.254/latest/meta-data"),
      /Only public external job URLs can be fetched/,
    );

    const parsedGh = await crawlerParserService.parse({
      url: "https://boards.greenhouse.io/razorpay/jobs/12345",
      platform: "GREENHOUSE",
      html: `
        <html><body>
          <h1 class="app-title">Staff Systems Engineer</h1>
          <span class="company-name">Razorpay</span>
          <div class="location">Bengaluru, India</div>
          <div id="content">Build distributed payment processing engines with Go and TypeScript.</div>
        </body></html>
      `,
    });
    assert.equal(parsedGh.title, "Staff Systems Engineer");
    assert.equal(parsedGh.company, "Razorpay");
    assert.equal(parsedGh.location, "Bengaluru, India");
    assert.ok(parsedGh.description.includes("distributed payment"));

    await assert.rejects(
      async () =>
        crawlerParserService.parse({
          url: "https://boards.greenhouse.io/razorpay/jobs/999",
          platform: "GREENHOUSE",
          html: "<html><body><p>This job is no longer available.</p></body></html>",
        }),
      /closed, expired, or no longer accepting/,
    );
  });
});
