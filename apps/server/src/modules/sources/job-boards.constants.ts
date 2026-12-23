/**
 * Public job boards that JobPilot collects openings from.
 *
 * Every entry was confirmed to answer with open positions. A board that stops
 * answering is retried less and less often (see job-opening.sync.ts), so a
 * stale entry costs very little.
 */

export type BoardProvider =
    | "greenhouse" | "ashby" | "lever" | "workday" | "smartrecruiters" | "oracle" | "eightfold"
    | "google" | "microsoft" | "amazon" | "apple"
    | "arbeitnow" | "remoteok";

export interface JobBoardDefinition {
    /** Unique key, for example "greenhouse:stripe". */
    key: string;
    provider: BoardProvider;
    slug: string;
    company: string;
    /** Workday, Oracle and Eightfold only. */
    host?: string;
    site?: string;
    locationId?: string;
    /** Boards with many openings in India are collected first. */
    priority?: boolean;
}

const GREENHOUSE: Record<string, string> = {
    airbnb: "Airbnb", airtable: "Airtable", affirm: "Affirm", anthropic: "Anthropic", asana: "Asana",
    block: "Block", brex: "Brex", cloudflare: "Cloudflare", coinbase: "Coinbase", databricks: "Databricks",
    datadog: "Datadog", discord: "Discord", dropbox: "Dropbox", druva: "Druva", duolingo: "Duolingo",
    elastic: "Elastic", fastly: "Fastly", figma: "Figma", gitlab: "GitLab", groww: "Groww",
    hackerrank: "HackerRank", highradius: "HighRadius", inmobi: "InMobi", instacart: "Instacart",
    intercom: "Intercom", lyft: "Lyft", mixpanel: "Mixpanel", mongodb: "MongoDB", monzo: "Monzo",
    netskope: "Netskope", newrelic: "New Relic", nuro: "Nuro", observeai: "Observe.AI", okta: "Okta",
    pagerduty: "PagerDuty", pinterest: "Pinterest", purestorage: "Pure Storage", qualtrics: "Qualtrics",
    razorpaysoftwareprivatelimited: "Razorpay", reddit: "Reddit", robinhood: "Robinhood", roblox: "Roblox",
    roku: "Roku", rubrik: "Rubrik", samsara: "Samsara", scaleai: "Scale AI", sigmoid: "Sigmoid",
    stripe: "Stripe", sumologic: "Sumo Logic", toast: "Toast", twilio: "Twilio", twitch: "Twitch",
    vercel: "Vercel", verkada: "Verkada", waymo: "Waymo", zoominfo: "ZoomInfo", zscaler: "Zscaler",
};

const ASHBY: Record<string, string> = {
    amplitude: "Amplitude", atlan: "Atlan", cohere: "Cohere", elevenlabs: "ElevenLabs", gainsight: "Gainsight",
    linear: "Linear", navi: "Navi", notion: "Notion", openai: "OpenAI", perplexity: "Perplexity",
    posthog: "PostHog", ramp: "Ramp", resend: "Resend", sarvam: "Sarvam AI", sentry: "Sentry",
    snowflake: "Snowflake", supabase: "Supabase", tekion: "Tekion", zapier: "Zapier",
};

const LEVER: Record<string, string> = {
    cred: "CRED", fampay: "FamPay", hevodata: "Hevo Data", matchgroup: "Match Group", meesho: "Meesho",
    mindtickle: "Mindtickle", palantir: "Palantir", paytm: "Paytm", zeta: "Zeta",
};

/** tenant, data centre, site, company */
const WORKDAY: Array<[string, string, string, string]> = [
    ["accenture", "wd103", "AccentureCareers", "Accenture"],
    ["adobe", "wd5", "external_experienced", "Adobe"],
    ["analogdevices", "wd1", "External", "Analog Devices"],
    ["astrazeneca", "wd3", "Careers", "AstraZeneca"],
    ["autodesk", "wd1", "Ext", "Autodesk"],
    ["bakerhughes", "wd5", "BakerHughes", "Baker Hughes"],
    ["barclays", "wd3", "External_Career_Site_Barclays", "Barclays"],
    ["blackrock", "wd1", "BlackRock_Professional", "BlackRock"],
    ["broadcom", "wd1", "External_Career", "Broadcom"],
    ["cadence", "wd1", "External_Careers", "Cadence"],
    ["cisco", "wd5", "Cisco_Careers", "Cisco"],
    ["citi", "wd5", "2", "Citi"],
    ["crowdstrike", "wd5", "crowdstrikecareers", "CrowdStrike"],
    ["db", "wd3", "DBWebsite", "Deutsche Bank"],
    ["expedia", "wd108", "search", "Expedia Group"],
    ["fil", "wd3", "001", "Fidelity International"],
    ["gehc", "wd5", "GEHC_ExternalSite", "GE HealthCare"],
    ["guidewire", "wd5", "external", "Guidewire"],
    ["hp", "wd5", "ExternalCareerSite", "HP"],
    ["hpe", "wd5", "Jobsathpe", "Hewlett Packard Enterprise"],
    ["intel", "wd1", "External", "Intel"],
    ["kla", "wd1", "Search", "KLA"],
    ["maersk", "wd3", "Maersk_Careers", "Maersk"],
    ["mastercard", "wd1", "CorporateCareers", "Mastercard"],
    ["micron", "wd1", "External", "Micron"],
    ["ms", "wd5", "External", "Morgan Stanley"],
    ["mufgub", "wd3", "MUFG-Careers", "MUFG"],
    ["novartis", "wd3", "Novartis_Careers", "Novartis"],
    ["nvidia", "wd5", "NVIDIAExternalCareerSite", "NVIDIA"],
    ["paypal", "wd1", "jobs", "PayPal"],
    ["philips", "wd3", "jobs-and-careers", "Philips"],
    ["ptc", "wd1", "PTC", "PTC"],
    ["pwc", "wd3", "Global_Experienced_Careers", "PwC"],
    ["redhat", "wd5", "jobs", "Red Hat"],
    ["salesforce", "wd12", "External_Career_Site", "Salesforce"],
    ["sanofi", "wd3", "SanofiCareers", "Sanofi"],
    ["sprinklr", "wd1", "careers", "Sprinklr"],
    ["statestreet", "wd1", "Global", "State Street"],
    ["thomsonreuters", "wd5", "External_Career_Site", "Thomson Reuters"],
    ["visa", "wd5", "Visa", "Visa"],
    ["wf", "wd1", "WellsFargoJobs", "Wells Fargo"],
    ["workday", "wd5", "Workday", "Workday"],
];

/** Oracle Recruiting: slug, host, site number, company, the site's id for India */
const ORACLE: Array<[string, string, string, string, string]> = [
    ["jpmorgan", "jpmc.fa.oraclecloud.com", "CX_1001", "JPMorgan Chase", "300000000289360"],
    ["oracle", "eeho.fa.us2.oraclecloud.com", "CX_45001", "Oracle", "300000000106947"],
];

/** Eightfold career sites: slug, host, domain, company */
const EIGHTFOLD: Array<[string, string, string, string]> = [
    ["netflix", "explore.jobs.netflix.net", "netflix.com", "Netflix"],
    ["hsbc", "hsbc.eightfold.ai", "hsbc.com", "HSBC"],
];

const SMARTRECRUITERS: Record<string, string> = {
    AbbVie: "AbbVie", BoschGroup: "Bosch", Continental: "Continental", Endava: "Endava", Eurofins: "Eurofins",
    Experian: "Experian", Freshworks: "Freshworks", Grab: "Grab", Intuitive: "Intuitive", LinkedIn3: "LinkedIn",
    Nagarro1: "Nagarro", NielsenIQ: "NielsenIQ", Sutherland: "Sutherland", Swiggy: "Swiggy",
    TheNielsenCompany: "Nielsen", WesternDigital: "Western Digital",
};

const PRIORITY = new Set([
    "google:google", "microsoft:microsoft", "amazon:amazon", "apple:apple", "smartrecruiters:Swiggy", "smartrecruiters:Freshworks",
    "greenhouse:groww", "greenhouse:inmobi", "greenhouse:razorpaysoftwareprivatelimited", "greenhouse:sigmoid",
    "greenhouse:highradius", "greenhouse:hackerrank", "greenhouse:rubrik", "greenhouse:stripe",
    "ashby:sarvam", "ashby:atlan", "ashby:tekion",
    "lever:meesho", "lever:cred", "lever:hevodata", "lever:zeta", "lever:paytm", "lever:fampay",
]);

function simpleBoards(provider: BoardProvider, companies: Record<string, string>): JobBoardDefinition[] {
    return Object.entries(companies).map(([slug, company]) => {
        const key = `${provider}:${slug}`;
        return { key, provider, slug, company, priority: PRIORITY.has(key) };
    });
}

export const JOB_BOARDS: readonly JobBoardDefinition[] = [
    ...simpleBoards("greenhouse", GREENHOUSE),
    ...simpleBoards("ashby", ASHBY),
    ...simpleBoards("lever", LEVER),
    ...WORKDAY.map(([tenant, dataCentre, site, company]): JobBoardDefinition => ({
        key: `workday:${tenant}`,
        provider: "workday",
        slug: tenant,
        company,
        host: `${tenant}.${dataCentre}.myworkdayjobs.com`,
        site,
    })),
    ...ORACLE.map(([slug, host, site, company, locationId]): JobBoardDefinition => ({ key: `oracle:${slug}`, provider: "oracle", slug, company, host, site, locationId })),
    ...EIGHTFOLD.map(([slug, host, site, company]): JobBoardDefinition => ({ key: `eightfold:${slug}`, provider: "eightfold", slug, company, host, site })),
    ...simpleBoards("smartrecruiters", SMARTRECRUITERS),
    // Employers with their own career sites.
    ...simpleBoards("google", { google: "Google" }),
    ...simpleBoards("microsoft", { microsoft: "Microsoft" }),
    ...simpleBoards("amazon", { amazon: "Amazon" }),
    ...simpleBoards("apple", { apple: "Apple" }),
    { key: "arbeitnow:feed", provider: "arbeitnow", slug: "feed", company: "Arbeitnow" },
    { key: "remoteok:feed", provider: "remoteok", slug: "feed", company: "Remote OK" },
];
