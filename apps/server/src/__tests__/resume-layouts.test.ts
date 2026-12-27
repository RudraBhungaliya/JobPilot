import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { prisma } from "@jobpilot/database";
import geminiProvider from "../core/llm/gemini.provider.js";
import providerFactory from "../core/llm/provider.factory.js";
import profileService from "../modules/profile/profile.service.js";
import resumeExtractor from "../modules/resume/resume.extractor.js";
import resumeParserService, { type ExtractedResumeData } from "../modules/resume/resume-parser.service.js";

const STYLE = "<style>body{font:11px Arial;margin:0;padding:24px}h1{margin:0}h2{font-size:13px;margin:10px 0 3px}.r{float:right}.c{display:flex;gap:20px}</style>";
let browser: Browser;
let folder: string;

before(async () => {
    browser = await chromium.launch();
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "jobpilot-layouts-"));
});
after(async () => {
    await browser.close();
    await fs.rm(folder, { recursive: true, force: true });
});

async function readPdf(name: string, html: string): Promise<ExtractedResumeData> {
    const page = await browser.newPage();
    await page.setContent(STYLE + html);
    const file = path.join(folder, `${name}.pdf`);
    await page.pdf({ path: file, format: "A4" });
    await page.close();
    const text = await resumeExtractor.extract(file);
    const provider = providerFactory.getProvider() as any;
    const original = provider.isConfigured;
    provider.isConfigured = () => false;
    try { return await resumeParserService.parseText(text); } finally { provider.isConfigured = original; }
}

const TWO_COLUMNS = `<div class=c><div style="width:32%"><h1>Priya<br>Raghavan</h1><h2>CONTACT</h2><p>priya.raghavan@example.com</p><p>+91 98765 43210</p><p>Bengaluru, Karnataka 560034</p>
<h2>SKILLS</h2><p>Python</p><p>Django</p><p>PostgreSQL</p><h2>LANGUAGES</h2><p>English (Fluent)</p><p>Tamil (Native)</p><h2>CERTIFICATIONS</h2><p>AWS Certified Solutions Architect – Associate, 2023</p></div>
<div style="width:68%"><h2>PROFILE</h2><p>Backend engineer with 4+ years of experience.</p><h2>WORK EXPERIENCE</h2><b>Senior Backend Engineer</b><div>Razorfin Technologies · Bengaluru <span class=r>Jan 2023 – Present</span></div><p>Led the ledger migration.</p>
<b>Software Engineer</b><div>Zentap Labs · Chennai <span class=r>Jul 2020 – Dec 2022</span></div><p>Built Django APIs.</p><h2>EDUCATION</h2><b>B.E. in Computer Science</b><div>Anna University, Chennai <span class=r>2016 – 2020</span></div><div>CGPA: 8.9/10</div>
<h2>PROJECTS</h2><b>LedgerLite</b> | Python, Redis<p>Open source double entry ledger.</p></div></div>`;

test("reads a two-column resume one column at a time", async () => {
    const data = await readPdf("columns", TWO_COLUMNS);
    assert.deepEqual([data.firstName, data.lastName, data.city, data.zipCode], ["Priya", "Raghavan", "Bengaluru", "560034"]);
    assert.deepEqual(data.experiences.map((job) => [job.title, job.company, job.startDate?.slice(0, 7), job.endDate?.slice(0, 7), job.currentlyWorking]), [
        ["Senior Backend Engineer", "Razorfin Technologies", "2023-01", undefined, true],
        ["Software Engineer", "Zentap Labs", "2020-07", "2022-12", undefined],
    ]);
    assert.deepEqual(data.educations.map((course) => [course.degree, course.institution, course.grade]), [["B.E.", "Anna University", "8.9/10"]]);
    assert.deepEqual(data.projects, [{ title: "LedgerLite", technologies: "Python, Redis", description: "Open source double entry ledger." }]);
    assert.deepEqual(data.certifications, [{ name: "AWS Certified Solutions Architect – Associate", issuedAt: "2023-01-01T00:00:00.000Z" }]);
    assert.deepEqual(data.languages, [{ name: "English", proficiency: "Fluent" }, { name: "Tamil", proficiency: "Native" }]);
});

test("keeps dates at the right margin on the line of their job", async () => {
    const data = await readPdf("dates", `<center><h1>Jordan A. Whitfield</h1><p>Austin, TX 78701 | (512) 555-0142 | jordan@example.com</p></center><h2>PROFESSIONAL EXPERIENCE</h2>
<div><b>Northbeam Analytics</b>, Austin, TX <span class=r>06/2021 – Present</span></div><i>Staff Software Engineer</i><p>Designed a streaming platform.</p><div><b>Northbeam Analytics</b>, Austin, TX <span class=r>03/2019 – 06/2021</span></div><i>Software Engineer II</i><p>Owned the dashboard.</p>`);
    assert.deepEqual(data.experiences.map((job) => [job.title, job.company, job.startDate?.slice(0, 7)]), [["Staff Software Engineer", "Northbeam Analytics", "2021-06"], ["Software Engineer II", "Northbeam Analytics", "2019-03"]]);
    assert.deepEqual([data.zipCode, data.phone], ["78701", "(512) 555-0142"]);
});

test("reads a graduate's education table and projects", async () => {
    const data = await readPdf("table", `<h1>AMAN KUMAR VERMA</h1><p>aman@example.com • 9876501234 • Lucknow, Uttar Pradesh, India</p><h2>EDUCATION</h2><table border=1><tr><th>Degree</th><th>Institute</th><th>Year</th><th>Score</th></tr>
<tr><td>B.Tech (Information Technology)</td><td>Harcourt Butler Technical University, Kanpur</td><td>2021-2025</td><td>7.9 CGPA</td></tr><tr><td>Class XII (CBSE)</td><td>City Montessori School, Lucknow</td><td>2021</td><td>92%</td></tr><tr><td>Class X (CBSE)</td><td>City Montessori School, Lucknow</td><td>2019</td><td>94%</td></tr></table>
<h2>PROJECTS</h2><p><b>Weatherly – Forecast App</b> (React, Tailwind CSS) https://github.com/amanv/weatherly</p><p>Shows forecasts.</p>`);
    assert.deepEqual(data.educations.map((course) => [course.degree, course.institution, course.grade]), [
        ["B.Tech", "Harcourt Butler Technical University", "7.9"], ["Class XII", "City Montessori School", "92%"], ["Class X", "City Montessori School", "94%"],
    ]);
    assert.equal(data.projects?.[0]?.githubUrl, "https://github.com/amanv/weatherly");
});

test("reads headings and names with spread out letters", async () => {
    const data = await readPdf("spaced", `<h1 style="letter-spacing:6px">S A R A &nbsp; D ’ S O U Z A</h1><p>sara.dsouza@example.com, Mumbai</p><h2>W O R K &nbsp; E X P E R I E N C E</h2><p><b>Data Analyst, Quantiva Pvt Ltd</b> (Aug'22 - Till Date)</p><p>Built dashboards.</p>`);
    assert.deepEqual([data.firstName, data.lastName], ["Sara", "D’Souza"]);
    assert.deepEqual(data.experiences.map((job) => [job.title, job.company, job.currentlyWorking]), [["Data Analyst", "Quantiva Pvt Ltd", true]]);
});

test("a scan is read by the language model", async (t) => {
    const provider = geminiProvider as any;
    t.mock.method(provider, "isConfigured", () => true);
    const transcribe = t.mock.method(provider, "transcribe", async () => "Asha Rao\nasha@example.com");
    const file = path.join(folder, "photo.png");
    await fs.writeFile(file, "picture");
    assert.match(await resumeExtractor.extract(file), /Asha Rao/);
    assert.equal(transcribe.mock.calls[0]!.arguments[1], "image/png");
});

test("projects, certifications and languages are saved once", async (t) => {
    const userId = `resume-sections-${Date.now()}`;
    t.after(() => prisma.user.deleteMany({ where: { id: userId } }));
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com`, password: "x" } });
    const data = await readPdf("saved", TWO_COLUMNS);
    await profileService.mergeResume(userId, data);
    const profile = (await profileService.mergeResume(userId, data))!;
    assert.deepEqual([profile.profileProjects.length, profile.certifications.length, profile.languages.length, profile.zipCode], [1, 1, 2, "560034"]);
});

test("null characters in a file are left out", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const directory = await mkdtemp(`${tmpdir()}/jobpilot-null-`);
    try {
        await writeFile(`${directory}/resume.txt`, "Asha\0 Rao\nEngineer\0");
        assert.equal(await resumeExtractor.extract(`${directory}/resume.txt`), "Asha Rao\nEngineer");
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
