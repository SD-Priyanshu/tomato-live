import { randomUUID } from "node:crypto";
import { Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { maxGeoLatitude } from "../../infra/redis/client";
import { signToken } from "../../middleware/auth";
import { rateLimit, RATE_LIMITS_PER_MINUTE } from "../../middleware/rate-limit";

export const authRouter = Router();

authRouter.post("/auth/login", rateLimit(RATE_LIMITS_PER_MINUTE.login, 60, "login"), async (req, res) => {
  const input = z.object({
    email: z.string().email().max(254),
    password: z.string().min(1).max(128)
  }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
  }
  res.json({ token: signToken({ id: user.id, role: user.role }), actor: { id: user.id, role: user.role } });
});

export const evalRouter = Router();

evalRouter.post("/eval/actors", rateLimit(1000, 60, "evaluation"), async (req, res) => {
  const input = z.object({
    riders: z.number().int().min(0).max(100),
    restaurants: z.number().int().min(1).max(20),
    customers: z.number().int().min(1).max(100),
    near: z.object({ lat: z.number().min(-maxGeoLatitude).max(maxGeoLatitude), lng: z.number().min(-180).max(180) }),
    rider_capacity: z.number().int().min(1).max(10)
  }).parse(req.body);
  const passwordHash = await bcrypt.hash(randomUUID(), 10);
  const users: Array<{ id: string; email: string; role: Role; passwordHash: string }> = [];
  const riderRows = Array.from({ length: input.riders }, () => {
    const userId = randomUUID();
    const riderId = randomUUID();
    users.push({ id: userId, email: `eval-${randomUUID()}@tomato.invalid`, role: Role.RIDER, passwordHash });
    return { id: riderId, userId, capacity: input.rider_capacity };
  });
  const restaurantRows = Array.from({ length: input.restaurants }, (_, i) => {
    const ownerId = randomUUID();
    const restaurantId = randomUUID();
    users.push({ id: ownerId, email: `eval-${randomUUID()}@tomato.invalid`, role: Role.RESTAURANT, passwordHash });
    return {
      id: restaurantId,
      ownerId,
      name: `Evaluation Restaurant ${i + 1}`,
      lat: Math.max(-maxGeoLatitude, Math.min(maxGeoLatitude, input.near.lat + ((i % 5) - 2) * 0.001)),
      lng: Math.max(-180, Math.min(180, input.near.lng + ((i % 3) - 1) * 0.001))
    };
  });
  const customers = Array.from({ length: input.customers }, () => {
    const id = randomUUID();
    users.push({ id, email: `eval-${randomUUID()}@tomato.invalid`, role: Role.CUSTOMER, passwordHash });
    return { id, token: signToken({ id, role: Role.CUSTOMER }) };
  });
  const menuRows = restaurantRows.flatMap((restaurant) => [
    { id: randomUUID(), restaurantId: restaurant.id, name: "Tomato meal", priceMinor: 500, active: true },
    { id: randomUUID(), restaurantId: restaurant.id, name: "Paneer meal", priceMinor: 750, active: true }
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.user.createMany({ data: users });
    if (riderRows.length) await tx.rider.createMany({ data: riderRows });
    await tx.restaurant.createMany({ data: restaurantRows });
    await tx.menuItem.createMany({ data: menuRows });
  });
  const riders = riderRows.map((rider) => {
    const user = users.find((item) => item.id === rider.userId)!;
    return { id: rider.id, token: signToken({ id: user.id, role: Role.RIDER }), capacity: rider.capacity };
  });
  const restaurants = restaurantRows.map((restaurant) => {
    const user = users.find((item) => item.id === restaurant.ownerId)!;
    return {
      id: restaurant.id,
      token: signToken({ id: user.id, role: Role.RESTAURANT }),
      ...(req.get("X-Include-Menu") === "true" ? {
        menu_items: menuRows.filter((item) => item.restaurantId === restaurant.id)
          .map((item) => ({ id: item.id, name: item.name, price_minor: item.priceMinor }))
      } : {})
    };
  });
  res.status(201).json({ riders, restaurants, customers });
});
