import { Hono } from "hono";
import type { AppEnv } from "../../http";
import { agents } from "./agents";
import { alerts } from "./alerts";
import { decide } from "./decide";
import { devices } from "./devices";
import { operations } from "./operations";
import { policy } from "./policy";
import { report } from "./report";
import { servers } from "./servers";

/** Under /api/workspaces/:workspaceId/gate, behind `inWorkspace`. */
export const gate = new Hono<AppEnv>();
gate.route("/agents", agents);
gate.route("/alerts", alerts);
gate.route("/devices", devices);
gate.route("/operations", decide);
gate.route("/operations", operations);
gate.route("/policy", policy);
gate.route("/report", report);
gate.route("/servers", servers);
