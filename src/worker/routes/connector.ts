import { Hono } from "hono";
import type { AppEnv } from "../http";

/** What a server's connector calls: enrolling once, then staying connected. */
export const connector = new Hono<AppEnv>();
