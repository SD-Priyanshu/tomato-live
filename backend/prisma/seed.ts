import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { prisma } from "../src/infra/db/prisma";

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Demo seed is disabled in production");
  }
  const password = "tomato-demo-123";
  const passwordHash = await bcrypt.hash(password, 12);
  const accounts = [
    { email: "customer@tomato.local", role: Role.CUSTOMER },
    { email: "restaurant@tomato.local", role: Role.RESTAURANT },
    { email: "rider@tomato.local", role: Role.RIDER },
    { email: "admin@tomato.local", role: Role.ADMIN }
  ];
  const users = [];
  for (const account of accounts) {
    users.push(await prisma.user.upsert({
      where: { email: account.email },
      update: { passwordHash, role: account.role },
      create: { ...account, passwordHash }
    }));
  }
  const restaurantOwner = users.find((user) => user.role === Role.RESTAURANT);
  const riderUser = users.find((user) => user.role === Role.RIDER);
  if (!restaurantOwner || !riderUser) throw new Error("Seed accounts were not created");
  const restaurant = await prisma.restaurant.upsert({
    where: { ownerId: restaurantOwner.id },
    update: { lat: 28.6139, lng: 77.209, name: "Tomato Demo Kitchen" },
    create: { ownerId: restaurantOwner.id, lat: 28.6139, lng: 77.209, name: "Tomato Demo Kitchen" }
  });
  const rider = await prisma.rider.upsert({
    where: { userId: riderUser.id },
    update: { capacity: 2 },
    create: { userId: riderUser.id, capacity: 2 }
  });
  for (const item of [
    { name: "Tomato meal", priceMinor: 500 },
    { name: "Paneer meal", priceMinor: 750 }
  ]) {
    const existing = await prisma.menuItem.findFirst({ where: { restaurantId: restaurant.id, name: item.name } });
    if (existing) {
      await prisma.menuItem.update({ where: { id: existing.id }, data: { ...item, active: true } });
    } else {
      await prisma.menuItem.create({ data: { ...item, restaurantId: restaurant.id } });
    }
  }
  console.info("Demo accounts seeded", {
    email_domains: accounts.map((account) => account.email),
    password,
    restaurant_id: restaurant.id,
    rider_id: rider.id
  });
}

main().finally(async () => prisma.$disconnect());
