import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { Role } from "@prisma/client";
import { env } from "../config/env";
import { AppError } from "../errors/app-error";

export interface AuthActor {
  id: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      actor?: AuthActor;
      requestId?: string;
    }
  }
}

export function signToken(actor: AuthActor): string {
  return jwt.sign({ role: actor.role }, env.JWT_SECRET, {
    subject: actor.id,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: "12h",
    algorithm: "HS256"
  });
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    next(new AppError(401, "UNAUTHORIZED", "Bearer token required"));
    return;
  }
  try {
    const payload = jwt.verify(header.slice(7), env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE
    }) as JwtPayload;
    if (typeof payload.sub !== "string" || !Object.values(Role).includes(payload.role as Role)) {
      throw new Error("Invalid claims");
    }
    req.actor = { id: payload.sub, role: payload.role as Role };
    next();
  } catch {
    next(new AppError(401, "UNAUTHORIZED", "Invalid or expired bearer token"));
  }
}

export function requireRoles(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.actor) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
    } else if (!roles.includes(req.actor.role)) {
      next(new AppError(403, "FORBIDDEN", "Insufficient role"));
    } else {
      next();
    }
  };
}
