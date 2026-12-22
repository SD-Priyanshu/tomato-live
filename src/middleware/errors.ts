import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../errors/app-error";

export function notFound(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, "NOT_FOUND", "Route not found"));
}

export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction): void {
  void next;
  let appError = error instanceof AppError ? error : undefined;
  if (error instanceof Error && "type" in error) {
    if (error.type === "entity.parse.failed") appError = new AppError(400, "INVALID_JSON", "Malformed JSON");
    if (error.type === "entity.too.large") appError = new AppError(413, "PAYLOAD_TOO_LARGE", "Payload exceeds 64 KiB");
  }
  if (error instanceof ZodError) {
    appError = new AppError(400, "INVALID_INPUT", "Request validation failed", error.issues);
  } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    appError = new AppError(409, "CONFLICT", "A conflicting record already exists");
  }
  if (!appError) {
    req.log?.error({ err: error, request_id: req.requestId }, "Unhandled request error");
    appError = new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred");
  }
  res.status(appError.status).json({
    error: {
      code: appError.code,
      message: appError.message,
      request_id: req.requestId ?? "unknown",
      details: appError.details
    }
  });
}
