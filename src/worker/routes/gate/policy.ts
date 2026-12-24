import { Hono } from "hono";
import type { AppEnv } from "../../http";

/** The workspace's rules. */
export const policy = new Hono<AppEnv>();
