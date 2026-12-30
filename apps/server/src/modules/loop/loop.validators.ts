import { z } from "zod";

const names = (what: string, most: number) => z.array(z.string().trim().min(1).max(120), { error: `${what} must be a list.` }).max(most, `Choose at most ${most} ${what.toLowerCase()}.`);
const word = z.string().trim().max(60).nullish().transform((value) => value || undefined);
/** LoopService brings numbers into their range, so a wrong one only means "use the default". */
const amount = z.coerce.number().finite().nullish().catch(undefined).transform((value) => value ?? undefined);

const fields = {
    name: z.string({ error: "Give the search loop a name." }).trim().min(1, "Give the search loop a name.").max(120, "The name is too long."),
    // Every title is searched in every location, so both are limited.
    targetJobTitles: names("Job titles", 10).min(1, "Add at least one job title."),
    targetCountries: names("Countries", 20).optional(),
    targetLocations: names("Locations", 20).optional(),
    excludedCompanies: names("Excluded companies", 200).optional(),
    includedCompanies: names("Included companies", 200).optional(),
    remotePreference: word,
    experienceLevel: word,
    employmentTypes: names("Employment types", 10).optional(),
    minimumCompensation: amount,
    maximumCompensation: amount,
    targetTiers: names("Company tiers", 10).optional(),
    autoApplyEnabled: z.boolean().optional(),
    dailyApplicationLimit: amount,
    dailyDiscoveryLimit: amount,
    minimumMatchScore: amount,
    priorityStrategy: word,
    resumeId: z.string().max(100).nullish().transform((value) => value || undefined),
};

export const createLoopSchema = z.object(fields);
export const updateLoopSchema = z.object(fields).partial().extend({ status: z.enum(["ACTIVE", "PAUSED"], { error: "A loop is either active or paused." }).optional() });
