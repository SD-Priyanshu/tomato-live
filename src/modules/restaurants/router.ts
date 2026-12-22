import { Role } from "@prisma/client";
import { Router } from "express";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { authenticate } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rate-limit";

export const restaurantsRouter = Router();
restaurantsRouter.use(authenticate);

restaurantsRouter.get("/", rateLimit(120, 60, "restaurants"), async (req, res) => {
  if (req.actor?.role !== Role.CUSTOMER && req.actor?.role !== Role.ADMIN) {
    throw new AppError(403, "FORBIDDEN", "Customers only");
  }
  const restaurants = await prisma.restaurant.findMany({
    orderBy: { name: "asc" },
    include: { menuItems: { where: { active: true }, orderBy: { name: "asc" } } }
  });
  res.json({
    restaurants: restaurants.map((restaurant) => ({
      id: restaurant.id,
      name: restaurant.name,
      location: { lat: restaurant.lat, lng: restaurant.lng },
      menu_items: restaurant.menuItems.map((item) => ({
        id: item.id,
        name: item.name,
        price_minor: item.priceMinor
      }))
    }))
  });
});
