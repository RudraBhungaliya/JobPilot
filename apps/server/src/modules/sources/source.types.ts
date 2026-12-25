import type { EmployerCategory } from "./job-opening.repository.js";

export interface SourceSearchInput {
    keyword: string;
    location?: string;
    remote?: boolean;
    tier?: 'MNC' | 'SEMI_MNC' | 'STARTUP' | 'ALL' | string;
    companyTier?: 'MNC' | 'SEMI_MNC' | 'STARTUP' | 'ALL';
    /** Only openings a candidate in India can take. */
    indiaOnly?: boolean;
    category?: EmployerCategory;
    /** Openings to skip, for the next page. */
    offset?: number;
}

export interface SourceJob {
    externalId : string;
    title: string;
    company: string;
    url : string;
    location?: string;
    /** Every place the job is offered in, when there is more than one. */
    allLocations?: string;
    description: string;
    source : string;
    applyUrl?: string;
    department?: string;
    employmentType?: string;
    workMode?: string;
    isRemote?: boolean;
    /** Only present when the employer published it. */
    salaryText?: string;
    skills?: string[];
    publishedAt?: Date;
}

export interface JobSource {
    name : string;
    search(
        input : SourceSearchInput,
    ) : Promise<SourceJob[]>;
}

export type SearchOptions = SourceSearchInput;
