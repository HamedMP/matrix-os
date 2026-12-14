import { describe, expect, it } from "vitest";
import { appIntegrationReplyBytes } from "../../packages/contracts/src/app-capabilities.js";
import { INTEGRATION_PRESENTATION } from "../../packages/contracts/src/integration-marketplace.js";
import { MANAGED_WRITE_ACTIONS } from "../../packages/kernel/src/hooks.js";
import { getService, listServices } from "../../packages/gateway/src/integrations/registry.js";
import { GOOGLE_SERVICES } from "../../packages/gateway/src/integrations/google.js";
import { OFFICE_READ_ACTIONS, OFFICE_WRITE_ACTIONS, officeReadActions } from "../../packages/gateway/src/integrations/office-actions.js";
import { GMAIL_COMPOSE_READ_ACTIONS, GMAIL_COMPOSE_WRITE_ACTIONS } from "../../packages/gateway/src/integrations/gmail-compose.js";
import { GMAIL_SERVICE } from "../../packages/gateway/src/integrations/gmail.js";
import { GOOGLE_CALENDAR_SCHEDULING_READ_ACTIONS, GOOGLE_CALENDAR_SCHEDULING_WRITE_ACTIONS } from "../../packages/gateway/src/integrations/google-calendar-scheduling.js";
import { EMPLOYEE_MAIL_READS, EMPLOYEE_MAIL_WRITES } from "../../packages/gateway/src/integrations/employee-mail.js";

const OFFICE_WRITES = [
  "gmail/create_html_draft", "gmail/create_reply_draft", "gmail/update_draft", "gmail/delete_draft",
  "gmail/send_draft", "gmail/batch_modify", "gmail/send_employee_mail",
  "google_calendar/create_event_with_attendees", "google_calendar/update_event_details",
  "google_calendar/delete_event", "google_calendar/respond_event",
  "microsoft_outlook/send_employee_mail",
];
const OFFICE_READS = [
  "gmail/list_threads_query", "gmail/get_thread", "gmail/get_label", "gmail/list_drafts", "gmail/mailbox_identities",
  "google_calendar/free_busy", "google_calendar/get_event",
  "microsoft_outlook/mailbox_identities", "microsoft_outlook/employee_inbox", "microsoft_outlook/employee_sent",
];
const keys = (map: Record<string, Record<string, unknown>>) =>
  Object.entries(map).flatMap(([service, actions]) => Object.keys(actions).map(action => `${service}/${action}`));
const MIB = 1024 * 1024;

describe("office mail and calendar action wiring", () => {
  it("collects the exact reviewed office writes and reads", () => {
    expect(keys(OFFICE_WRITE_ACTIONS).sort()).toEqual([...OFFICE_WRITES].sort());
    expect(keys(OFFICE_READ_ACTIONS).sort()).toEqual([...OFFICE_READS].sort());
  });

  it("collects the action objects exactly as the owning module defines them", () => {
    for (const [service, actions] of Object.entries(GOOGLE_CALENDAR_SCHEDULING_WRITE_ACTIONS)) {
      for (const [id, action] of Object.entries(actions)) expect(OFFICE_WRITE_ACTIONS[service]?.[id]).toBe(action);
    }
    expect(officeReadActions("google_calendar")).toEqual(GOOGLE_CALENDAR_SCHEDULING_READ_ACTIONS);
    expect(officeReadActions("gmail")).toEqual({ ...GMAIL_COMPOSE_READ_ACTIONS, ...EMPLOYEE_MAIL_READS.gmail });
    expect(officeReadActions("microsoft_outlook")).toEqual(EMPLOYEE_MAIL_READS.microsoft_outlook);
    for (const [service, actions] of Object.entries(EMPLOYEE_MAIL_WRITES)) {
      for (const [id, action] of Object.entries(actions)) expect(OFFICE_WRITE_ACTIONS[service]?.[id]).toBe(action);
    }
    for (const [id, action] of Object.entries(GMAIL_COMPOSE_WRITE_ACTIONS.gmail!)) expect(OFFICE_WRITE_ACTIONS.gmail?.[id]).toBe(action);
    expect(officeReadActions("slack")).toEqual({});
  });

  it("publishes every office action on its service in the live registry with validation", () => {
    for (const [map, risk] of [[OFFICE_WRITE_ACTIONS, "write"], [OFFICE_READ_ACTIONS, "read"]] as const) {
      for (const [service, actions] of Object.entries(map)) {
        for (const [id, action] of Object.entries(actions)) {
          expect(getService(service)?.actions[id], `${service}/${id}`).toBe(action);
          expect(action.risk, `${service}/${id}`).toBe(risk);
          expect(action.paramsSchema, `${service}/${id}`).toBeDefined();
          expect(action.directApi, `${service}/${id}`).toBeDefined();
          for (const key of Object.keys(action.params)) expect(typeof action.params[key]!.type).toBe("string");
        }
      }
    }
  });

  it("never shadows an action that Google Calendar or Gmail already defined", () => {
    const before = GOOGLE_SERVICES.google_calendar!.actions;
    for (const key of [...OFFICE_WRITES, ...OFFICE_READS].filter((entry) => entry.startsWith("google_calendar/"))) {
      const action = key.split("/")[1]!;
      expect(Object.hasOwn(before, action), key).toBe(false);
    }
    for (const key of [...OFFICE_WRITES, ...OFFICE_READS].filter((entry) => entry.startsWith("gmail/"))) {
      expect(Object.hasOwn(GMAIL_SERVICE.actions, key.split("/")[1]!), key).toBe(false);
    }
    expect(getService("google_calendar")?.actions.list_events).toBe(before.list_events);
  });

  it("limits Outlook extensions to employee mail and leaves Calendar read-only", () => {
    expect(Object.keys(OFFICE_WRITE_ACTIONS.microsoft_outlook ?? {})).toEqual(["send_employee_mail"]);
    expect(Object.keys(OFFICE_READ_ACTIONS.microsoft_outlook ?? {}).sort()).toEqual([
      "employee_inbox", "employee_sent", "mailbox_identities",
    ]);
    expect(OFFICE_WRITE_ACTIONS.microsoft_outlook_calendar).toBeUndefined();
    expect(OFFICE_READ_ACTIONS.microsoft_outlook_calendar).toBeUndefined();
    const outlook = getService("microsoft_outlook_calendar")!.actions;
    for (const action of ["create_event_with_attendees", "update_event", "delete_event", "respond_event", "get_schedule"]) {
      expect(Object.hasOwn(outlook, action), action).toBe(false);
    }
    expect(INTEGRATION_PRESENTATION.microsoft_outlook_calendar!.description).toBe("Read calendars and events");
  });

  it("requires owner approval for every office write and none for office reads", () => {
    for (const key of OFFICE_WRITES) expect(MANAGED_WRITE_ACTIONS.has(key), key).toBe(true);
    for (const key of OFFICE_READS) expect(MANAGED_WRITE_ACTIONS.has(key), key).toBe(false);
  });

  it("registers no destructive office action", () => {
    for (const key of [...OFFICE_WRITES, ...OFFICE_READS]) {
      const [service, action] = key.split("/");
      expect(getService(service!)?.actions[action!]?.risk, key).not.toBe("destructive");
    }
    for (const service of listServices().filter(entry => entry.id.includes("calendar"))) {
      expect(Object.values(service.actions).every(action => action.risk !== "destructive"), service.id).toBe(true);
    }
  });

  it("raises the reply cap for a month of Google Calendar events only", () => {
    expect(appIntegrationReplyBytes("google_calendar", "list_events")).toBe(MIB);
    expect(appIntegrationReplyBytes("google_calendar", "free_busy")).toBe(256 * 1024);
    expect(appIntegrationReplyBytes("microsoft_outlook_calendar", "list_events")).toBe(256 * 1024);
    expect(appIntegrationReplyBytes("gmail", "get_attachment")).toBe(1.5 * MIB);
    expect(appIntegrationReplyBytes("gmail", "get_thread")).toBe(1.5 * MIB);
    expect(appIntegrationReplyBytes("gmail", "list_threads_query")).toBe(256 * 1024);
  });
});
