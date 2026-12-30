import { publicMessage } from "../../core/errors/public-message.js";
import { AppError } from "../../core/errors/AppError.js";
import type { Request, Response } from "express";
import loopService from "./loop.service.js";
import { createLoopSchema, updateLoopSchema } from "./loop.validators.js";
import loopExecutionEngine from "./loop-execution.engine.js";

/** A loop that does not exist, or belongs to somebody else, is a 404. Anything else is a refused request. */
const statusOf = (error: unknown) => (error instanceof AppError ? error.statusCode : 400);

export class LoopController {
  private getUserId(req: Request): string {
    if (req.user?.id) return req.user.id;
    throw new Error("Authentication required.");
  }

  create = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loop = await loopService.createLoop(userId, createLoopSchema.parse(req.body));
      return res.status(201).json({
        success: true,
        data: loop,
        message: "Job search loop created successfully.",
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to create job search loop."),
      });
    }
  };

  getAll = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loops = await loopService.getLoops(userId);
      return res.json({
        success: true,
        data: loops,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        message: publicMessage(err, "Failed to fetch job search loops."),
      });
    }
  };

  getById = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const loop = await loopService.getLoopById(userId, loopId);
      return res.json({
        success: true,
        data: loop,
      });
    } catch (err: any) {
      return res.status(404).json({
        success: false,
        message: publicMessage(err, "Loop not found."),
      });
    }
  };

  update = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const loop = await loopService.updateLoop(userId, loopId, updateLoopSchema.parse(req.body));
      return res.json({
        success: true,
        data: loop,
        message: "Loop updated successfully.",
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to update loop."),
      });
    }
  };

  delete = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const result = await loopService.deleteLoop(userId, loopId);
      return res.json(result);
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to delete loop."),
      });
    }
  };

  pause = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const loop = await loopService.updateLoop(userId, loopId, { status: "PAUSED" });
      return res.json({
        success: true,
        data: loop,
        message: `Loop "${loop.name}" has been paused.`,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to pause loop."),
      });
    }
  };

  resume = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const loop = await loopService.updateLoop(userId, loopId, { status: "ACTIVE" });
      return res.json({
        success: true,
        data: loop,
        message: `Loop "${loop.name}" has been resumed.`,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to resume loop."),
      });
    }
  };

  run = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const syncPipeline = req.body?.syncPipeline !== false;
      const result = await loopService.runLoop(userId, loopId, { syncPipeline });
      return res.json(result);
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to execute loop run."),
      });
    }
  };

  runDue = async (_req: Request, res: Response) => {
    try {
      const results = await loopExecutionEngine.executeDueLoops();
      return res.json({
        success: true,
        data: results,
        message: `Processed ${results.length} due search loop(s).`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        message: publicMessage(err, "Failed to process due loops."),
      });
    }
  };

  getEngineStatus = async (_req: Request, res: Response) => {
    try {
      const status = loopExecutionEngine.getStatus();
      return res.json({
        success: true,
        data: status,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        message: publicMessage(err, "Failed to get engine status."),
      });
    }
  };

  matchJobs = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const persistApplications = req.body?.persistApplications !== false;
      const matches = await loopService.matchLoopJobs(userId, loopId, { persistApplications });
      return res.json({
        success: true,
        data: matches,
        count: matches.length,
        message: `Matched and ranked ${matches.length} jobs for loop.`,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to match loop jobs."),
      });
    }
  };

  getMatches = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const matches = await loopService.getLoopMatches(userId, loopId);
      return res.json({
        success: true,
        data: matches,
        count: matches.length,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to fetch loop matches."),
      });
    }
  };

  syncPipeline = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const forceQueue = req.body?.forceQueue === true;
      const result = await loopService.syncLoopPipeline(userId, loopId, { forceQueue });
      return res.json({
        success: true,
        data: result,
        message: result.message,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to sync loop pipeline."),
      });
    }
  };

  getPipelineStats = async (req: Request, res: Response) => {
    try {
      const userId = await this.getUserId(req);
      const loopId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const stats = await loopService.getLoopPipelineStats(userId, loopId);
      return res.json({
        success: true,
        data: stats,
      });
    } catch (err: any) {
      return res.status(statusOf(err)).json({
        success: false,
        message: publicMessage(err, "Failed to get loop pipeline stats."),
      });
    }
  };
}

export default new LoopController();

