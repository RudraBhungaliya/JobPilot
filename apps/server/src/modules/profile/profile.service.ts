import profileRepository from "./profile.repository.js";

import type { ExtractedResumeData } from "../resume/resume-parser.service.js";
import type {
    CreateProfileDTO,
    UpdateProfileDTO,
} from "./profile.validators.js";

class ProfileService {
    async createProfile(
        userId: string,
        data: CreateProfileDTO,
    ) {
        return profileRepository.create(
            userId,
            data,
        );
    }

    async getProfile(
        userId: string,
    ) {
        return profileRepository.findByUserId(userId);
    }

    async updateProfile(
        userId: string,
        data: UpdateProfileDTO,
    ) {
        return profileRepository.update(
            userId,
            data,
        );
    }

    /** Saves what a resume says without touching anything it does not mention. */
    async mergeResume(userId: string, data: ExtractedResumeData, resumeId?: string) {
        return profileRepository.mergeResume(userId, data, resumeId);
    }

    async deleteProfile(
        userId: string,
    ) {
        return profileRepository.delete(
            userId,
        );
    }
}

export default new ProfileService();
