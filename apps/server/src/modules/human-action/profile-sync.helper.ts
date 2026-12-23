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

    // Only complete an empty history, and only with what the candidate wrote.
    const education = String(answers["missing-field-education-history"] ?? answers["Education History"] ?? "").trim();
    if (education && profile.educations.length === 0) {
        const separator = education.includes(". ") ? ". " : ",";
        const [institution = education, ...degree] = education.split(separator);
        await prisma.profileEducation.create({
            data: { profileId: profile.id, institution: institution.trim(), degree: degree.join(separator).trim() },
        });
    }

    const experience = String(answers["missing-field-work-experience"] ?? answers["Work Experience"] ?? "").trim();
    if (experience && profile.experiences.length === 0) {
        const [, title = "", company = experience] = experience.match(/^(.+?)\s*(?:@| at )\s*(.+)$/i) ?? [];
        await prisma.profileExperience.create({
            data: { profileId: profile.id, company: company.trim(), title: title.trim(), description: experience },
        });
    }

    for (const [key, rawVal] of Object.entries(answers)) {
        if (rawVal === undefined || rawVal === null) continue;
        const strVal = String(rawVal).trim();
        if (!strVal) continue;
        const lowerKey = key.toLowerCase();
        // Long questions, and questions about other people, only look like profile fields.
        if (key.length > 60 || /referr|reference|emergency|manager|supervisor|spouse|parent/.test(lowerKey)) continue;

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
            // "Yes" answers one employer's question about one country. It says nothing in general.
            if (parseBooleanAnswer(rawVal) === null) profileUpdates.workAuthorization = strVal;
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
