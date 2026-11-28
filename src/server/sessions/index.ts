import type { Router } from "../core.ts";
import { getAttempt, join, joinInfo, myAttempts, recordEvent, saveAnswers, submitAttempt } from "./attempts.ts";
import {
  archiveRoom, closeRoom, createRoom, deleteRoom, getRoom, gradingQueue, listRooms,
  openRoom, roomResults, saveGrades, updateRoom,
} from "./rooms.ts";

export { applyDue, gradePending } from "./rooms.ts";

export function registerSessions(router: Router): void {
  router.route("GET", "/api/v1/rooms", "staff", listRooms);
  router.route("POST", "/api/v1/rooms", "staff", createRoom);
  router.route("GET", "/api/v1/rooms/:id", "staff", getRoom);
  router.route("GET", "/api/v1/rooms/:id/monitor", "staff", getRoom);
  router.route("PATCH", "/api/v1/rooms/:id", "staff", updateRoom);
  router.route("DELETE", "/api/v1/rooms/:id", "staff", deleteRoom);
  router.route("POST", "/api/v1/rooms/:id/open", "staff", openRoom);
  router.route("POST", "/api/v1/rooms/:id/close", "staff", closeRoom);
  router.route("POST", "/api/v1/rooms/:id/archive", "staff", archiveRoom);
  router.route("GET", "/api/v1/rooms/:id/results", "staff", roomResults);
  router.route("GET", "/api/v1/rooms/:id/grading", "staff", gradingQueue);
  router.route("PUT", "/api/v1/attempts/:id/grades", "staff", saveGrades);

  router.route("GET", "/api/v1/join/:code", "public", joinInfo);
  router.route("POST", "/api/v1/join/:code", "public", join);
  router.route("GET", "/api/v1/attempts/:id", "guest", getAttempt);
  router.route("PATCH", "/api/v1/attempts/:id/answers", "guest", saveAnswers);
  router.route("POST", "/api/v1/attempts/:id/submit", "guest", submitAttempt);
  router.route("POST", "/api/v1/attempts/:id/events", "guest", recordEvent);
  router.route("GET", "/api/v1/me/attempts", "user", myAttempts);
}
