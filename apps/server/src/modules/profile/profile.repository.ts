import { prisma, type Prisma } from "@jobpilot/database";

import { AppError } from "../../core/errors/AppError.js";
import { canonicalSkill } from "../agent/evaluation/matching.service.js";
import { yearsFromHistory } from "../resume/resume.dates.js";
import type { ExtractedResumeData } from "../resume/resume-parser.service.js";

import type {
    CreateProfileDTO,
    UpdateProfileDTO,
} from "./profile.validators.js";

/** The latest entry comes first, because forms and applications use the first one. */
const LATEST_FIRST = [{ startDate: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }] satisfies Prisma.ProfileExperienceOrderByWithRelationInput[];
const FULL_PROFILE = {
    skills: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    experiences: { orderBy: [{ currentlyWorking: "desc" }, ...LATEST_FIRST] },
    educations: { orderBy: LATEST_FIRST },
    languages: true, certifications: true, profileProjects: true, profileLinks: true, resumes: true,
} satisfies Prisma.ProfileInclude;

const LINK_LABELS = { github: "GitHub", linkedin: "LinkedIn", portfolio: "Portfolio", leetcode: "LeetCode", codeforces: "Codeforces" } as const;

const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(pvt|private|ltd|limited|inc|llp|llc|corp|the)\b/g, " ").replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string) => {
    const [first, second] = [plain(a), plain(b)];
    return !!first && !!second && (first === second || ` ${first} `.includes(` ${second} `) || ` ${second} `.includes(` ${first} `));
};
/** "B.Tech" and "Bachelor of Technology" name the same degree. */
const degreeLevel = (degree: string) => /ph\.?\s?d|doctor/i.test(degree) ? "doctorate" : /^\s*(m\.?\s?(tech|e|sc|s|com|a|ca)\b|mba|mca|master)/i.test(degree) ? "master" : /^\s*(b\.?\s?(tech|e|sc|s|com|a|ca|ba)\b|bachelor)/i.test(degree) ? "bachelor" : plain(degree);
const present = <T extends object>(value: T): Partial<T> => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined && field !== null && field !== "")) as Partial<T>;

class ProfileRepository {
    async create(
        userId: string,
        data: CreateProfileDTO,
    ) {
        const { skills, experiences, educations, languages, certifications, projects, ...profileData } = data;
        return prisma.profile.create({
            data: {
                ...profileData,
                userId,
                ...(skills ? { skills: { create: skills } } : {}),
                ...(experiences ? { experiences: { create: experiences } } : {}),
                ...(educations ? { educations: { create: educations } } : {}),
                ...(languages ? { languages: { create: languages } } : {}),
                ...(certifications ? { certifications: { create: certifications } } : {}),
                ...(projects ? { profileProjects: { create: projects } } : {}),
            },
            include: FULL_PROFILE,
        });
    }

    async findByUserId(
        userId: string,
    ) {
        return prisma.profile.findUnique({
            where: {
                userId,
            },
            include: FULL_PROFILE,
        });
    }

    async update(
        userId: string,
        data: UpdateProfileDTO,
    ) {
        const existing = await prisma.profile.findUnique({ where: { userId }, select: { id: true } });
        const { firstName, lastName, phone } = data;
        if (!existing && (!firstName?.trim() || !lastName?.trim() || !phone?.trim())) {
            throw new AppError("First name, last name, and phone are required to create a candidate profile.", 400, "PROFILE_INCOMPLETE");
        }
        const { skills, experiences, educations, languages, certifications, projects, ...profileData } = data;
        return prisma.$transaction(async (tx) => {
            const profile = existing
                ? await tx.profile.update({ where: { userId }, data: profileData })
                : await tx.profile.create({ data: { ...profileData, firstName: firstName!, lastName: lastName!, phone, userId } });
            const replacements = [
                ["skills", skills], ["experiences", experiences], ["educations", educations], ["languages", languages], ["certifications", certifications], ["profileProjects", projects],
            ] as const;
            for (const [relation, rows] of replacements) {
                if (rows === undefined) continue;
                // The relationship names are fixed here; request data only supplies row values.
                if (relation === "skills") {
                    // Forms send only the names, so the other details of a kept skill are carried over.
                    const stored = new Map((await tx.profileSkill.findMany({ where: { profileId: profile.id } })).map((row) => [row.name.toLowerCase(), row]));
                    await tx.profileSkill.deleteMany({ where: { profileId: profile.id } });
                    if (skills?.length) await tx.profileSkill.createMany({ data: skills.map((row) => {
                        const old = stored.get(row.name.toLowerCase());
                        return { category: old?.category, level: old?.level, yearsOfExperience: old?.yearsOfExperience, ...row, profileId: profile.id };
                    }) });
                }
                if (relation === "experiences") { await tx.profileExperience.deleteMany({ where: { profileId: profile.id } }); if (experiences?.length) await tx.profileExperience.createMany({ data: experiences.map((row) => ({ ...row, profileId: profile.id })) }); }
                if (relation === "educations") { await tx.profileEducation.deleteMany({ where: { profileId: profile.id } }); if (educations?.length) await tx.profileEducation.createMany({ data: educations.map((row) => ({ ...row, profileId: profile.id })) }); }
                if (relation === "languages") { await tx.profileLanguage.deleteMany({ where: { profileId: profile.id } }); if (languages?.length) await tx.profileLanguage.createMany({ data: languages.map((row) => ({ ...row, profileId: profile.id })) }); }
                if (relation === "certifications") { await tx.profileCertification.deleteMany({ where: { profileId: profile.id } }); if (certifications?.length) await tx.profileCertification.createMany({ data: certifications.map((row) => ({ ...row, profileId: profile.id })) }); }
                if (relation === "profileProjects") { await tx.profileProject.deleteMany({ where: { profileId: profile.id } }); if (projects?.length) await tx.profileProject.createMany({ data: projects.map((row) => ({ ...row, profileId: profile.id })) }); }
            }
            return tx.profile.findUnique({ where: { id: profile.id }, include: FULL_PROFILE });
        });
    }

    /**
     * Adds what a resume says to the profile. Only values found in the resume are
     * written; everything else in the profile, including older jobs and courses,
     * stays as it is. Returns null when there is no profile yet and the resume
     * has no name to create one with.
     */
    async mergeResume(userId: string, data: ExtractedResumeData, resumeId?: string) {
        return prisma.$transaction(async (tx) => {
            // Two uploads at once would otherwise both add the same entries.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`profile:${userId}`}))`;
            const existing = await tx.profile.findUnique({ where: { userId }, include: { skills: true, experiences: true, educations: true, profileLinks: true, profileProjects: true, certifications: true, languages: true } });
            const links = present({ github: data.github, linkedin: data.linkedin, portfolio: data.portfolio, leetcode: data.leetcode, codeforces: data.codeforces });
            const fields = present({
                firstName: data.firstName, middleName: data.middleName, lastName: data.lastName, email: data.email, phone: data.phone,
                city: data.city, state: data.state, country: data.country, zipCode: data.zipCode, address: existing?.address ? undefined : data.address, summary: data.summary,
                currentTitle: data.currentTitle, currentCompany: data.currentCompany,
                yearsOfExperience: data.yearsOfExperience ?? (existing?.yearsOfExperience == null ? yearsFromHistory(data.experiences) : undefined),
                ...links,
            });
            const firstName = data.firstName ?? existing?.firstName;
            if (!firstName) return null;
            const { id: profileId } = existing
                ? await tx.profile.update({ where: { userId }, data: fields })
                : await tx.profile.create({ data: { ...fields, firstName, lastName: data.lastName ?? "", userId } });

            const known = new Set((existing?.skills ?? []).map((skill) => canonicalSkill(skill.name).toLowerCase()));
            const skills = data.skills.filter(({ name }) => {
                const key = canonicalSkill(name).toLowerCase();
                return known.has(key) ? false : known.add(key);
            });
            if (skills.length > 0) await tx.profileSkill.createMany({ data: skills.map(({ name, category }) => ({ name, category, profileId })) });

            const jobs = [...(existing?.experiences ?? [])];
            for (const row of data.experiences) {
                const at = jobs.filter((job) => sameName(job.company, row.company));
                const match = at.find((job) => plain(job.title) === plain(row.title))
                    ?? at.find((job) => !!row.startDate && job.startDate?.toISOString().slice(0, 7) === row.startDate.slice(0, 7))
                    ?? (at.length === 1 && data.experiences.filter((job) => sameName(job.company, row.company)).length === 1 ? at[0] : undefined);
                const values = present(row);
                if (match) {
                    jobs.splice(jobs.indexOf(match), 1);
                    // A job that has ended is no longer the current one, and the other way round.
                    const status = row.currentlyWorking ? { currentlyWorking: true, endDate: null } : row.endDate ? { currentlyWorking: false } : {};
                    await tx.profileExperience.update({ where: { id: match.id }, data: { ...values, ...status } });
                } else {
                    await tx.profileExperience.create({ data: { ...values, company: row.company, title: row.title, profileId } });
                }
            }

            const courses = [...(existing?.educations ?? [])];
            for (const row of data.educations) {
                const at = courses.filter((course) => sameName(course.institution, row.institution));
                const match = at.find((course) => degreeLevel(course.degree) === degreeLevel(row.degree));
                const values = present(row);
                if (match) {
                    courses.splice(courses.indexOf(match), 1);
                    await tx.profileEducation.update({ where: { id: match.id }, data: values });
                } else {
                    await tx.profileEducation.create({ data: { ...values, degree: row.degree, institution: row.institution, profileId } });
                }
            }

            const ownProjects = [...(existing?.profileProjects ?? [])];
            // "DeployDock" and "DeployDock: Cloud Deployment Platform" are one project.
            const projectName = (title: string) => plain(title.split(/[:|(–—]|\s-\s/)[0]!) || plain(title);
            for (const row of data.projects ?? []) {
                const match = ownProjects.find((project) => projectName(project.title) === projectName(row.title));
                if (match) {
                    ownProjects.splice(ownProjects.indexOf(match), 1);
                    await tx.profileProject.update({ where: { id: match.id }, data: present(row) });
                } else {
                    await tx.profileProject.create({ data: { ...present(row), title: row.title, profileId } });
                }
            }
            for (const row of data.certifications ?? []) {
                const match = existing?.certifications.find((certification) => plain(certification.name) === plain(row.name));
                if (match) await tx.profileCertification.update({ where: { id: match.id }, data: present(row) });
                else await tx.profileCertification.create({ data: { ...present(row), name: row.name, profileId } });
            }
            for (const row of data.languages ?? []) {
                const match = existing?.languages.find((language) => plain(language.name) === plain(row.name));
                if (match) await tx.profileLanguage.update({ where: { id: match.id }, data: present(row) });
                else await tx.profileLanguage.create({ data: { ...present(row), name: row.name, profileId } });
            }

            for (const [key, url] of Object.entries(links) as Array<[keyof typeof LINK_LABELS, string]>) {
                const label = LINK_LABELS[key];
                const stored = existing?.profileLinks.find((link) => link.label.toLowerCase() === label.toLowerCase());
                if (stored) await tx.profileLink.update({ where: { id: stored.id }, data: { url } });
                else await tx.profileLink.create({ data: { label, url, profileId } });
            }

            if (resumeId) await tx.resume.updateMany({ where: { id: resumeId, userId }, data: { profileId } });
            return tx.profile.findUnique({ where: { id: profileId }, include: FULL_PROFILE });
        }, { timeout: 15_000 });
    }

    async delete(
        userId: string,
    ) {
        return prisma.profile.delete({
            where: {
                userId,
            },
        });
    }
}

export default new ProfileRepository();
