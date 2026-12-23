import test from "node:test";
import assert from "node:assert/strict";
import matchingService, { KNOWN_TECH_SKILLS } from "../modules/agent/evaluation/matching.service.js";

const detect = (text: string) => KNOWN_TECH_SKILLS.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);

test("everyday words are not detected as skills", () => {
    for (const text of [
        "Take the next step and shape our next generation of products",
        "Work with the rest of the team, and rest assured we care",
        "React to incidents quickly",
        "Internships start in spring",
        "Results and scripts",
        "Our C-suite and category C licences",
    ]) assert.deepEqual(detect(text), [], text);
});

test("skills are detected in the ways employers write them", () => {
    const cases: Record<string, string[]> = {
        "C++": ["C++", "Modern C++, Linux", "c++17", "(C++)", "C/C++"],
        "C#": ["C#", "C# and .NET"],
        TypeScript: ["TypeScript", "typescript/react", "TypeScript."],
        PostgreSQL: ["PostgreSQL", "Postgres 16", "postgresql,"],
        "Node.js": ["Node.js", "NodeJS", "Node, Python", "node.js."],
        "Next.js": ["Next.js", "NextJS", "Next JS", "(next.js)"],
        REST: ["REST APIs", "RESTful services", "rest api"],
        React: ["React", "ReactJS", "React.js and Redux"],
    };
    for (const [skill, texts] of Object.entries(cases)) {
        for (const text of texts) assert.ok(detect(text).includes(skill), `${skill} in "${text}"`);
    }
    assert.ok(!detect("JavaScript").includes("Java"));
    assert.ok(!detect("C# developer").includes("C++"));
});

test("a skill the candidate has does not match an everyday word", () => {
    const result = matchingService.matchSkills(["REST", "Next.js", "React"], "Take the next step with the rest of the team and react to customers. Python required.");
    assert.deepEqual(result.matchedSkills, []);
    assert.deepEqual(result.missingSkills, ["Python"]);
});

test("spelling differences still match, once, in the candidate's own spelling", () => {
    const result = matchingService.matchSkills(["NextJS", "nodejs", "Postgres", "Next.js", "c++"], "Next.js, Node.js, PostgreSQL, C++ and TypeScript");
    assert.deepEqual(result.matchedSkills, ["NextJS", "nodejs", "Postgres", "c++"]);
    assert.deepEqual(result.missingSkills, ["TypeScript"]);
});

test("skills without a pattern need a whole word", () => {
    assert.deepEqual(matchingService.matchSkills(["Figma", "C", "React Native"], "C++ and C# with configmaps. React.").matchedSkills, []);
    assert.deepEqual(matchingService.matchSkills(["Figma", "C", "React Native"], "Figma, C, React Native").matchedSkills, ["Figma", "C", "React Native"]);
});
