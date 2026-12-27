import test from "node:test";
import assert from "node:assert/strict";
import { buildCandidateFit, findSkillGap, findUnsuitable, requiredYears, vacancyKey } from "../modules/matching/job-suitability.js";

const now = Date.parse("2026-12-23T00:00:00Z");
const student = buildCandidateFit({
    currentTitle: "SDE Intern", yearsOfExperience: 0.1, country: "India", city: "Ahmedabad", willingToRelocate: true, workMode: "HYBRID",
    skills: [], experiences: [], educations: [{ degree: "B.Tech" }], targetRoles: [], preferredLocations: [],
} as never);
const reasonFor = (title: string, more: Record<string, unknown> = {}, ignore: never[] = []) =>
    findUnsuitable(student, { title, location: "Bengaluru, India", ...more } as never, ignore, now)?.reason ?? null;

test("Roles a student developer could get are kept", () => {
    for (const title of ["Software Engineer Intern", "Associate Software Engineer", "Full Stack Developer", "SDE I Intern, Amazon University Talent Acquisition", "Frontend Engineer"]) {
        assert.equal(reasonFor(title), null, title);
    }
});

test("Other professions are removed, even when their title says engineer", () => {
    for (const title of ["Strategic Account Executive, Retail", "Field Engineer, Healthcare", "Product Manager - Auth", "Support Engineer (APAC)", "Recruiter", "Forward Deployed Engineer - India", "VM Brakes - Algorithm Software Developer", "ETF Product Specialist, Agentic AI"]) {
        assert.equal(reasonFor(title), "role", title);
    }
});

test("Roles above the candidate's experience are removed", () => {
    for (const title of ["Senior Backend Engineer", "Staff Engineer, Core Infrastructure", "Engineering Manager", "Intermediate Backend Engineer"]) {
        assert.equal(reasonFor(title), "seniority", title);
    }
    assert.equal(reasonFor("Software Engineer", { description: "You have 5+ years of experience with Go." }), "experience");
    assert.equal(reasonFor("Full Stack Developer 7 to 8 yrs"), "experience");
    assert.equal(reasonFor("Software Engineer Intern", { description: "Our founders have 20 years of experience." }), null);
});

test("The required experience is found however the employer writes it", () => {
    const cases: Array<[string, number | null]> = [
        // Taken from real adverts
        ["Must have skills: AI\nGood to have skills : NA\nMinimum 12 year(s) of experience is required", 12],
        ["Preferred qualifications: Automotive\nAdditional Information\n6 to 10 years", 6],
        ["Additional Information\n> 6yrs", 6],
        ["What is needed to succeed\n· 10+ years shipping full-stack products end-to-end", 10],
        ["Good communication skills\n• 4-6 years of relevant experience", 4],
        ["Desired Candidate Profile:\n• 3-5 years of technical experience", 3],
        ["We are seeking candidates who have 2-8 years of experience in automation", 2],
        ["• At least five years of trade compliance experience", 5],
        ["Technical Leadership: Over 8 years in software engineering", 8],
        ["Basic qualifications\n- 1+ years of software development experience\nPreferred qualifications\n- 3+ years of distributed systems", 1],
        ["• 4-6 years of experience preferred", 4],
        // Not about the candidate
        ["We’ve been innovating fearlessly for 40 years to create solutions", null],
        ["In over 37 years, Eurofins has grown from one laboratory", null],
        ["Bosch Group is more than 139 years old organization", null],
        ["Educational Qualification : 15 years full time education", null],
        ["Over the past 20 years, Amazon has reinvented shopping", null],
        ["Up to 3 years of experience writing production code", null],
        ["Bachelors + 0 years of previous experience", 0],
    ];
    for (const [text, years] of cases) assert.equal(requiredYears(text), years, text);
});

test("Places the candidate cannot work in, old adverts and resume collections are removed", () => {
    assert.equal(reasonFor("Software Engineer", { location: "Remote, United Kingdom" }), "location");
    assert.equal(reasonFor("Software Engineer", { location: "Remote" }), null);
    assert.equal(reasonFor("Software Engineer", { publishedAt: "2026-06-01T00:00:00Z" }), "age");
    assert.equal(reasonFor("Evergreen - Software Engineer"), "vacancy");
});

test("One shared keyword is not enough outside the candidate's own field", () => {
    assert.equal(findSkillGap(student, "Software Engineer", 1, 2), null);
    assert.equal(findSkillGap(student, "Software Engineer", 0, 4)?.reason, "skills");
    assert.equal(findSkillGap(student, "Data Engineer", 1, 0)?.reason, "skills");
});

test("A level such as Intern does not make every internship fit", () => {
    const loop = buildCandidateFit({ currentTitle: "SDE Intern", yearsOfExperience: 0.1, country: "India", educations: [] } as never, ["SDE Intern", "Intern", "Software Engineering Intern"]);
    const reason = (title: string) => findUnsuitable(loop, { title, location: "Bengaluru, India" } as never, [], now)?.reason ?? null;
    for (const title of ["Talent Acquisition Intern", "Talent Branding Intern", "Product Management Intern", "Mechanical Engineering Intern"]) assert.equal(reason(title), "role", title);
    for (const title of ["Software Engineering Intern", "Software Engineer Intern", "Machine Learning, AI Intern"]) assert.equal(reason(title), null, title);
    // A search for internships returns internships.
    for (const title of ["Associate SDE", "Full Stack Engineer", "Software Engineer"]) assert.equal(reason(title), "seniority", title);
    // With nothing but a level, the candidate's own profile decides.
    assert.deepEqual(buildCandidateFit({ currentTitle: "SDE Intern", educations: [] } as never, ["Intern"]).targetTitles, ["SDE Intern"]);
});

test("Copies of one vacancy are recognised", () => {
    const key = (title: string) => vacancyKey({ title, company: "Accenture", location: "Bengaluru" });
    assert.equal(key("Full Stack Engineer - Product Copy 02"), key("Full Stack Engineer - Product"));
    assert.notEqual(key("Full Stack Engineer - Product"), key("Full Stack Engineer - Data"));
});
