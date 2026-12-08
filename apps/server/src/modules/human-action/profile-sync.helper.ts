import { prisma } from "@jobpilot/database";

function parseBooleanAnswer(val: unknown): boolean | null {
    if (typeof val === "boolean") return val;
    const lower = String(val ?? "").trim().toLowerCase();
    if (["true", "yes", "1", "on", "agree"].includes(lower)) return true;
    if (["false", "no", "0", "off", "disagree"].includes(lower)) return false;
    return null;
}

/**
 * Persists user-provided HITL / checkpoint answers back into the candidate's
 * Profile, ProfileEducation, and ProfileExperience records so subsequent
 * applications reuse the verified answers automatically.
 */
export async function syncAnswersToProfile(
    userId: string,
    answers: Record<string, any>,
): Promise<void> {
    if (!answers || typeof answers !== "object" || Object.keys(answers).length === 0) {
        return;
    }

    const profile = await prisma.profile.findUnique({
        where: { userId },
        include: { educations: true, experiences: true },
    });
    if (!profile) return;

    const profileUpdates: Record<string, any> = {};

    const eduVal =
        answers["missing-field-education-history"] ||
        answers["Education History"] ||
        answers["education"] ||
        answers["highestDegree"];
    if (eduVal && typeof eduVal === "string" && eduVal.trim()) {
        let inst = eduVal.trim();
        let deg = "Undergraduate Degree";
        if (inst.includes(".")) {
            const parts = inst.split(".");
            inst = parts[0]?.trim() || inst;
            deg = parts.slice(1).join(".").trim() || deg;
        } else if (inst.includes(",")) {
            const parts = inst.split(",");
            inst = parts[0]?.trim() || inst;
            deg = parts.slice(1).join(",").trim() || deg;
        }
        if (profile.educations.length === 0) {
            await prisma.profileEducation.create({
                data: {
                    profileId: profile.id,
                    institution: inst,
                    degree: deg,
                    currentlyStudying: true,
                },
            });
        } else {
            await prisma.profileEducation.update({
                where: { id: profile.educations[0]!.id },
                data: { institution: inst, degree: deg },
            });
        }
    }

    const expVal =
        answers["missing-field-work-experience"] ||
        answers["Work Experience"] ||
        answers["experience"];
    if (expVal && typeof expVal === "string" && expVal.trim()) {
        let comp = expVal.trim();
        let title = profile.currentTitle || "Software Engineer";
        if (comp.includes("@")) {
            const parts = comp.split("@");
            title = parts[0]?.trim() || title;
            comp = parts[1]?.trim() || comp;
        } else if (comp.includes(" at ")) {
            const parts = comp.split(" at ");
            title = parts[0]?.trim() || title;
            comp = parts[1]?.trim() || comp;
        }
        if (profile.experiences.length === 0) {
            await prisma.profileExperience.create({
                data: {
                    profileId: profile.id,
                    company: comp,
                    title,
                    description: expVal.trim(),
                    currentlyWorking: true,
                },
            });
        } else {
            await prisma.profileExperience.update({
                where: { id: profile.experiences[0]!.id },
                data: { company: comp, title, description: expVal.trim() },
            });
        }
        profileUpdates.currentCompany = comp;
        profileUpdates.currentTitle = title;
    }

    for (const [key, rawVal] of Object.entries(answers)) {
        if (rawVal === undefined || rawVal === null) continue;
        const strVal = String(rawVal).trim();
        if (!strVal) continue;
        const lowerKey = key.toLowerCase();

        if (/first.?name|missing-field-first-name/.test(lowerKey)) profileUpdates.firstName = strVal;
        else if (/last.?name|missing-field-last-name/.test(lowerKey)) profileUpdates.lastName = strVal;
        else if (/email.?address|^email$|missing-field-email/.test(lowerKey)) profileUpdates.email = strVal;
        else if (/phone|mobile|missing-field-phone/.test(lowerKey)) profileUpdates.phone = strVal;
        else if (/^city$|city.?town/.test(lowerKey) && !profile.city) profileUpdates.city = strVal;
        else if (/^state$|province/.test(lowerKey) && !profile.state) profileUpdates.state = strVal;
        else if (/^country$|nation/.test(lowerKey) && !profile.country) profileUpdates.country = strVal;
        else if (/zip|postal|pincode/.test(lowerKey) && !profile.zipCode) profileUpdates.zipCode = strVal;
        else if (/^address$|street.?address/.test(lowerKey) && !profile.address) profileUpdates.address = strVal;
        else if (/location/.test(lowerKey) && !profile.location) profileUpdates.location = strVal;
        else if (/linkedin/.test(lowerKey) && !profile.linkedin) profileUpdates.linkedin = strVal;
        else if (/github/.test(lowerKey) && !profile.github) profileUpdates.github = strVal;
        else if (/portfolio|website/.test(lowerKey) && !profile.portfolio) profileUpdates.portfolio = strVal;
        else if (/gender/.test(lowerKey) && !profile.gender) profileUpdates.gender = strVal;
        else if (/nationality|citizenship/.test(lowerKey) && !profile.nationality) profileUpdates.nationality = strVal;
        else if (/work.?auth|authorized.*work|legally.*work|right.?to.?work/.test(lowerKey)) {
            profileUpdates.workAuthorization = strVal;
        } else if (/visa.?status/.test(lowerKey)) {
            profileUpdates.visaStatus = strVal;
        } else if (/sponsor/.test(lowerKey)) {
            const b = parseBooleanAnswer(rawVal);
            if (b !== null) profileUpdates.sponsorshipRequired = b;
        } else if (/18.?or.?older|legal.?age|age.?18/.test(lowerKey)) {
            const b = parseBooleanAnswer(rawVal);
            if (b !== null) profileUpdates.is18OrOlder = b;
        } else if (/relocat/.test(lowerKey)) {
            const b = parseBooleanAnswer(rawVal);
            if (b !== null) profileUpdates.willingToRelocate = b;
        } else if (/expected.?salary|expected.?ctc/.test(lowerKey)) {
            const n = Number(strVal.replace(/[^0-9.]/g, ""));
            if (Number.isFinite(n) && n > 0) profileUpdates.expectedSalary = Math.round(n);
        } else if (/current.?salary|current.?ctc/.test(lowerKey)) {
            const n = Number(strVal.replace(/[^0-9.]/g, ""));
            if (Number.isFinite(n) && n > 0) profileUpdates.currentSalary = Math.round(n);
        } else if (/notice.?period/.test(lowerKey)) {
            const n = Number(strVal.replace(/[^0-9]/g, ""));
            if (Number.isFinite(n) && n >= 0) profileUpdates.noticePeriod = Math.round(n);
        }
    }

    if (Object.keys(profileUpdates).length > 0) {
        await prisma.profile.update({
            where: { id: profile.id },
            data: profileUpdates,
        });
    }
}
