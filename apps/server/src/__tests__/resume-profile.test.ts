import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@jobpilot/database";
import providerFactory from "../core/llm/provider.factory.js";
import candidateService from "../modules/agent/candidate/candidate.service.js";
import profileService from "../modules/profile/profile.service.js";
import resumeParser from "../modules/resume/resume.parser.js";
import resumeParserService from "../modules/resume/resume-parser.service.js";
import { findDateRange, parseResumeDate, yearsFromHistory } from "../modules/resume/resume.dates.js";

const COMPACT = `KAVYA MOHAN IYER
Ahmedabad 380015, Gujarat
+91 98765 43210 # kavya@example.com § GitHub ï LinkedIn
Education
Example Energy University (EEU), Gandhinagar, Gujarat 2024 to 2099
Bachelor of Technology in Computer Science & Engineering CGPA: 8.48 / 10
Technical Skills
Languages: C++, JavaScript, TypeScript, Go, C
Infrastructure, AI & Tools: Docker, Apache Kafka, AWS, REST APIs, Git,
GitHub, CI/CD Pipelines
Frameworks: Next.js, Node.js, PostgreSQL
Experience
nopExample Solutions Pvt. Ltd. Surat, Gujarat Apr 2026 to May 2026
SDE Intern MERN Stack, Redis, Apache Kafka, SQL
• Cut API latency by 60% with composite
SQL indexing and connection pooling.
Projects
Deployer: GitHub Repo
Links
https://github.com/kavya/deployer
https://github.com/kavya
https://www.linkedin.com/in/kavya-iyer`;

const STACKED = `Ananya Krishnan
Senior Backend Engineer | ananya.k@example.com | +91-98765-43210 | Bangalore, Karnataka, India
github.com/ananyak | linkedin.com/in/ananya-k | ananya.dev

WORK EXPERIENCE
Acme Payments Pvt. Ltd.
Senior Backend Engineer
Jan 2022 - Present | Bengaluru
- Built services in Go and Node.js
Beta Labs, Pune
Software Engineer    06/2019 – 12/2021
- C++ and TypeScript.

EDUCATION
B.Tech in Computer Science, National Institute of Technology, 2015 - 2019, CGPA: 8.9/10
Delhi Public School — Class XII, 2015, 94.2%`;

async function readWithoutModel(text: string) {
    const provider = providerFactory.getProvider() as any;
    const original = provider.isConfigured;
    provider.isConfigured = () => false;
    try { return await resumeParserService.parseText(text); } finally { provider.isConfigured = original; }
}

test("reads a compact resume with the dates beside the employer", async () => {
    const data = await readWithoutModel(COMPACT);
    assert.deepEqual([data.firstName, data.middleName, data.lastName], ["Kavya", "Mohan", "Iyer"]);
    assert.deepEqual([data.city, data.state, data.country], ["Ahmedabad", "Gujarat", "India"]);
    assert.equal(data.phone, "+91 98765 43210");
    assert.equal(data.github, "https://github.com/kavya", "the profile, not a repository");
    assert.equal(data.linkedin, "https://www.linkedin.com/in/kavya-iyer");
    assert.equal(data.portfolio, undefined);
    assert.equal(data.yearsOfExperience, undefined, "not stated");
    assert.deepEqual(data.educations, [{
        institution: "Example Energy University (EEU), Gandhinagar, Gujarat", degree: "Bachelor of Technology", fieldOfStudy: "Computer Science & Engineering",
        grade: "8.48 / 10", startDate: "2024-01-01T00:00:00.000Z", endDate: "2099-01-01T00:00:00.000Z", currentlyStudying: true,
    }]);
    assert.equal(data.experiences.length, 1);
    const [job] = data.experiences;
    assert.deepEqual([job!.company, job!.title, job!.location], ["nopExample Solutions Pvt. Ltd.", "SDE Intern", "Surat, Gujarat"]);
    assert.deepEqual([job!.startDate, job!.endDate], ["2026-04-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z"]);
    assert.match(job!.description!, /composite SQL indexing/);
    const skills = data.skills.map(({ name }) => name);
    for (const skill of ["C++", "C", "Go", "TypeScript", "Node.js", "Next.js", "PostgreSQL", "REST", "Apache Kafka", "Docker"]) assert.ok(skills.includes(skill), skill);
    assert.ok(!skills.includes("Kafka"), "already listed as Apache Kafka");
});

test("reads a resume with company, title and dates on separate lines", async () => {
    const data = await readWithoutModel(STACKED);
    assert.deepEqual(data.experiences.map((job) => [job.company, job.title, job.startDate?.slice(0, 7), job.endDate?.slice(0, 7), job.currentlyWorking]), [
        ["Acme Payments Pvt. Ltd.", "Senior Backend Engineer", "2022-01", undefined, true],
        ["Beta Labs", "Software Engineer", "2019-06", "2021-12", undefined],
    ]);
    assert.deepEqual(data.educations.map((course) => [course.degree, course.institution, course.grade]), [
        ["B.Tech", "National Institute of Technology", "8.9/10"], ["Class XII", "Delhi Public School", "94.2%"],
    ]);
    assert.equal(data.portfolio, "https://ananya.dev");
    assert.equal(data.city, "Bengaluru");
});

test("ordinary words are not skills", () => {
    const skills = resumeParser.parse("Asha Rao\nSummary\nReady for the next step with the rest of the team. I react quickly, go to meetings, and express ideas at every node and branch.").skills;
    assert.deepEqual(skills, []);
});

test("dates do not depend on the time zone", () => {
    assert.equal(parseResumeDate("Apr 2026"), "2026-04-01T00:00:00.000Z");
    assert.equal(parseResumeDate("06/2019"), "2019-06-01T00:00:00.000Z");
    assert.equal(parseResumeDate("Present"), undefined);
    assert.equal(findDateRange("Sept 2020 – till date")?.current, true);
    assert.equal(findDateRange("up to 60% and 85%"), null);
    assert.equal(yearsFromHistory([{ startDate: "2020-01-01", endDate: "2020-12-01" }, { startDate: "2020-06-01", endDate: "2021-06-01" }]), 1.5);
});

test("answers of the language model that the resume does not contain are dropped", async () => {
    const provider = providerFactory.getProvider() as any;
    const original = { isConfigured: provider.isConfigured, generateJSON: provider.generateJSON };
    provider.isConfigured = () => true;
    provider.generateJSON = async () => ({
        firstName: "Ananya", lastName: "Krishnan", state: "Goa", yearsOfExperience: 12, skills: ["Go", "Haskell"],
        experiences: [{ company: "Acme Payments Pvt. Ltd.", title: "Senior Backend Engineer", startDate: "2022-01", endDate: "Present" }, { company: "Invented Corp", title: "CTO" }],
        educations: [{ degree: "B.Tech", institution: "National Institute of Technology", grade: "9.9", endDate: "2020" }],
    });
    try {
        const data = await resumeParserService.parseText(STACKED);
        assert.equal(data.state, "Karnataka");
        assert.equal(data.yearsOfExperience, undefined);
        assert.ok(!data.skills.some(({ name }) => name === "Haskell"));
        assert.ok(!data.experiences.some(({ company }) => company === "Invented Corp"));
        assert.equal(data.educations.find(({ degree }) => degree === "B.Tech")?.grade, "8.9/10");
    } finally {
        Object.assign(provider, original);
    }
});

test("a resume adds to the profile without removing anything", async (t) => {
    const userId = `resume-merge-${Date.now()}`;
    t.after(() => prisma.user.deleteMany({ where: { id: userId } }));
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com`, password: "x" } });
    await prisma.profile.create({ data: {
        userId, firstName: "Kavya", lastName: "Iyer", phone: "1", zipCode: "380015", noticePeriod: 15, yearsOfExperience: 0.5,
        skills: { create: [{ name: "Golang", level: "Advanced" }, { name: "Figma" }] },
        educations: { create: { degree: "B.Tech", institution: "Example Energy University", startDate: new Date("2024-08-01") } },
        experiences: { create: [
            { company: "nopExample Solutions", title: "Intern", employmentType: "INTERNSHIP", startDate: new Date("2026-04-01") },
            { company: "Older Company", title: "Tutor", startDate: new Date("2023-01-01"), endDate: new Date("2023-06-01") },
        ] },
    } });

    const data = await readWithoutModel(COMPACT);
    await profileService.mergeResume(userId, data);
    const profile = (await profileService.mergeResume(userId, data))!;

    assert.equal(profile.zipCode, "380015");
    assert.equal(profile.noticePeriod, 15);
    assert.equal(profile.yearsOfExperience, 0.5);
    assert.equal(profile.phone, "+91 98765 43210");
    for (const field of ["gender", "pronouns", "nationality", "veteran", "disability", "workAuthorization", "dateOfBirth"] as const) assert.equal(profile[field], null, field);
    assert.equal(profile.skills.find(({ name }) => name === "Golang")?.level, "Advanced");
    assert.ok(profile.skills.some(({ name }) => name === "Figma"));
    assert.ok(!profile.skills.some(({ name }) => name === "Go"), "Golang and Go are one skill");
    assert.equal(profile.experiences.length, 2, "a second upload adds nothing");
    assert.equal(profile.experiences[0]!.title, "SDE Intern", "the latest job comes first");
    assert.equal(profile.experiences[0]!.employmentType, "INTERNSHIP");
    assert.equal(profile.educations.length, 1);
    assert.equal(profile.educations[0]!.grade, "8.48 / 10");
    assert.deepEqual(profile.profileLinks.map(({ label }) => label).sort(), ["GitHub", "LinkedIn"]);

    const candidate = await candidateService.buildContext(userId);
    assert.equal(candidate.nationality, null, "the country is not a nationality");

    // Saving the form sends only skill names.
    await profileService.updateProfile(userId, { skills: profile.skills.map(({ name }) => ({ name })) });
    const saved = await profileService.getProfile(userId);
    assert.equal(saved!.skills.find(({ name }) => name === "Golang")?.level, "Advanced");
});

test("a first resume creates the profile, and an unnamed one does not", async (t) => {
    const userId = `resume-first-${Date.now()}`;
    t.after(() => prisma.user.deleteMany({ where: { id: userId } }));
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com`, password: "x" } });
    assert.equal(await profileService.mergeResume(userId, { skills: [{ name: "Go" }], experiences: [], educations: [] }), null);
    const profile = await profileService.mergeResume(userId, await readWithoutModel(STACKED));
    assert.equal(profile!.firstName, "Ananya");
    assert.ok(profile!.yearsOfExperience! > 6, "counted from the dated jobs");
});
