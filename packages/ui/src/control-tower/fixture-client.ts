import {
  FACTORY_AVATAR_MAX_BYTES, sniffAvatarType,
  parseFactoryCommand,
  type FactoryEmployee, type LinkedAccountsResponse, type LinkedPerson, type FactoryErrorCode, type FactoryFileDetail, type FactoryFileKind, type FactoryFileSummary,
  type FactoryThreadMessage, type FileVersionSummary,
} from "@matrix-os/contracts/factory/client";
import {
  ControlTowerRequestError,
  type ControlTowerClient, type ControlTowerEvent, type FactoryStatus, type MessageTarget,
} from "./client.js";
import { demoAvatarImage, demoLinkedAccounts, fixtureDemoSeed } from "./fixture-demo.js";
import {
  FIXTURE_FACTORY_CONTENT, fixtureEmployee, fixtureLinkedAccounts, fixtureRoleContent, fixtureFile, fixtureMessage, fixtureSeed, fixtureTime, fixtureVersion, type FixtureRunRecord,
} from "./fixture-data.js";

export interface FixtureControlTowerOptions {
  role?: "owner" | "member";
  /** `factory_unavailable` and friends: the coordinator is not set up. */
  unavailableCode?: FactoryErrorCode | null;
  /** No factory files, employees or runs. */
  empty?: boolean;
  /** No employees (factories and runs remain). */
  noEmployees?: boolean;
  /** First run with shipped roles but no factory file, employees or runs. */
  firstRun?: boolean;
  /** A fuller team and a run in every stage, for design review (`?ct-demo=1`). */
  demo?: boolean;
  localMode?: boolean;
  /** Local test mode: whether a development GitHub token is already saved (default true). */
  devGithubToken?: boolean;
  latencyMs?: number;
}

export interface FixtureControlTowerClient extends ControlTowerClient {
  /** Every later call rejects with this code (or the generic error) until cleared. */
  setFailure(code: FactoryErrorCode | "generic" | null): void;
  /** Simulates a coordinator change signal. */
  emit(event: ControlTowerEvent): void;
  /** Moves an employee along onboarding (provisioning → needs_login → ready) and signals the change. */
  setEmployeeStatus(employeeId: string, status: FactoryEmployee["status"]): void;
}

interface FileRecord { summary: FactoryFileSummary; versions: FileVersionSummary[]; contents: string[] }

function fileRecords(empty: boolean, noFactory: boolean): Map<string, FileRecord> {
  const map = new Map<string, FileRecord>();
  if (empty) return map;
  const add = (summary: FactoryFileSummary, messages: string[], base: string) => {
    map.set(`${summary.kind}:${summary.id}`, {
      summary: { ...summary, version: messages.length },
      versions: messages.map((message, index) => fixtureVersion(index + 1, message)),
      contents: messages.map((message, index) => `${base}# v${index + 1}: ${message}\n`),
    });
  };
  if (!noFactory) add(fixtureFile({ kind: "factory", id: "matrix-os", name: "Matrix OS" }), ["Initial factory"], FIXTURE_FACTORY_CONTENT);
  add(fixtureFile({ kind: "role", id: "engineer", name: "Engineer", origin: "shipped" }), ["Initial engineer"],
    fixtureRoleContent("engineer", "Engineer", "Builds a change from a card and its conversation."));
  add(fixtureFile({ kind: "role", id: "reviewer", name: "Reviewer" }), ["Initial reviewer", "Insist on tests"],
    fixtureRoleContent("reviewer", "Reviewer", "Reviews a factory pull request and reports findings.", "codex"));
  return map;
}

const FIXTURE_AVATAR_MAX = 32;

/** An in-memory Control Tower backend with the spec journey's data, for tests and design work. */
export function createFixtureControlTowerClient(options: FixtureControlTowerOptions = {}): FixtureControlTowerClient {
  const seed = options.demo ? fixtureDemoSeed() : fixtureSeed();
  const bare = options.empty || options.firstRun;
  let employees: FactoryEmployee[] = bare || options.noEmployees ? [] : seed.employees;
  const runs: FixtureRunRecord[] = bare ? [] : seed.runs;
  const employeeThreads = new Map<string, FactoryThreadMessage[]>();
  const files = fileRecords(options.empty ?? false, options.firstRun ?? false);
  const listeners = new Set<(event: ControlTowerEvent) => void>();
  let failure: FactoryErrorCode | "generic" | null = null;
  let nextId = 100;
  /** Uploaded photos by etag: only the current one per employee is kept, and at most FIXTURE_AVATAR_MAX overall. */
  const avatars = new Map<string, Blob>();
  const dropAvatar = (employee: FactoryEmployee) => { if (employee.avatar.kind === "uploaded") avatars.delete(employee.avatar.etag); };
  const role = options.role ?? "owner";
  let linked: LinkedAccountsResponse = options.demo ? demoLinkedAccounts(role) : fixtureLinkedAccounts(role);
  const findPerson = (userId: string): LinkedPerson => {
    const person = linked.people.find((candidate) => candidate.userId === userId);
    if (!person) throw new ControlTowerRequestError("not_found", 404);
    return person;
  };
  const replacePerson = (next: LinkedPerson): LinkedPerson => {
    linked = { ...linked, people: linked.people.map((candidate) => candidate.userId === next.userId ? next : candidate) };
    return next;
  };
  /** A fake etag from the image bytes, 32 hex characters like the coordinator's. */
  const etagOf = async (image: Blob): Promise<string> => {
    const bytes = new Uint8Array(await image.arrayBuffer());
    let hash = 0x811c9dc5;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    return `${hash.toString(16).padStart(8, "0")}${(nextId++).toString(16).padStart(8, "0")}`.repeat(2);
  };

  async function act<T>(fn: () => T): Promise<T> {
    if (options.latencyMs) await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    if (failure) throw new ControlTowerRequestError(failure === "generic" ? null : failure, 500);
    return fn();
  }
  const emit = (event: ControlTowerEvent) => { for (const listener of [...listeners]) listener(event); };
  const requireOwner = () => { if (options.role === "member") throw new ControlTowerRequestError("owner_only", 403); };
  const findRun = (runId: string) => {
    const record = runs.find((candidate) => candidate.run.id === runId);
    if (!record) throw new ControlTowerRequestError("not_found", 404);
    return record;
  };
  const findEmployee = (employeeId: string) => {
    const employee = employees.find((candidate) => candidate.id === employeeId);
    if (!employee) throw new ControlTowerRequestError("not_found", 404);
    return employee;
  };
  const replaceEmployee = (next: FactoryEmployee) => {
    employees = employees.map((candidate) => candidate.id === next.id ? next : candidate);
    emit({ type: "employee.updated", employeeId: next.id, revision: next.revision, at: fixtureTime(0) });
    return next;
  };
  const findFile = (kind: FactoryFileKind, id: string) => {
    const record = files.get(`${kind}:${id}`);
    if (!record) throw new ControlTowerRequestError("not_found", 404);
    return record;
  };
  const threadMessages = (target: MessageTarget): FactoryThreadMessage[] => {
    if (target.threadId) {
      const record = runs.find((candidate) => candidate.thread.id === target.threadId);
      if (!record) throw new ControlTowerRequestError("not_found", 404);
      return record.messages;
    }
    if (target.employeeId) {
      findEmployee(target.employeeId);
      const list = employeeThreads.get(target.employeeId) ?? [];
      employeeThreads.set(target.employeeId, list);
      return list;
    }
    throw new ControlTowerRequestError("invalid_request", 400);
  };

  function setEmployeeStatus(employeeId: string, next: FactoryEmployee["status"]): void {
    const employee = employees.find((candidate) => candidate.id === employeeId);
    if (employee) replaceEmployee({ ...employee, status: next, revision: employee.revision + 1 });
  }

  let devGithubToken = options.devGithubToken ?? true;
  const status = (): FactoryStatus => ({
    available: !options.unavailableCode, code: options.unavailableCode ?? null, role: options.role ?? "owner",
    localMode: options.localMode ?? false, integrations: { github: devGithubToken, linear: false, slack: false },
    localSetup: options.localMode && options.role !== "member" ? { githubToken: devGithubToken } : null,
  });

  return {
    setFailure(code) { failure = code; },
    emit,
    setEmployeeStatus,
    getStatus: () => act(status),
    saveDevGithubToken: (token) => act(() => {
      requireOwner();
      if (!options.localMode) throw new ControlTowerRequestError("local_mode_refused", 403);
      if (!token) throw new ControlTowerRequestError("invalid_request", 400);
      devGithubToken = true;
    }),
    listRuns: () => act(() => ({ runs: runs.map((record) => record.run), nextCursor: null })),
    getRun: (runId) => act(() => {
      const record = findRun(runId);
      return { run: record.run, stages: record.stages, events: [], thread: record.thread, questions: record.questions, roleVersions: [{ roleId: "engineer", version: 1 }] };
    }),
    listMessages: (target, afterSeq = 0) => act(() => ({ messages: threadMessages(target).filter((message) => message.seq > afterSeq), nextAfterSeq: null })),
    postMessage: (target, input) => act(() => {
      const list = threadMessages(target);
      const threadId = target.threadId ?? `thr_employee${target.employeeId!.slice(4)}`;
      const message = fixtureMessage(threadId, list.length + 1, {
        id: `msg_fixturepost${nextId++}`, body: input.body, command: parseFactoryCommand(input.body)?.command ?? null,
        questionId: input.questionId ?? null, agentDelivery: "pending", deliveries: { control_tower: "delivered" },
      });
      list.push(message);
      if (input.questionId) {
        for (const record of runs) {
          record.questions = record.questions.map((question) => question.id === input.questionId && question.status === "open"
            ? { ...question, status: "answered", answer: input.body, answeredVia: "control_tower", answeredBy: "user:hamed", revision: question.revision + 1 }
            : question);
        }
      }
      emit({ type: "message.created", threadId, messageId: message.id, seq: message.seq, at: message.createdAt });
      return { message, duplicate: false };
    }),
    runCommand: (runId, command) => act(() => {
      const record = findRun(runId);
      if (command === "stop") record.run = { ...record.run, status: "cancelled", outcome: "cancelled", finishedAt: fixtureTime(5), revision: record.run.revision + 1 };
      if (command === "pause") record.run = { ...record.run, status: "paused", revision: record.run.revision + 1 };
      if (command === "resume") record.run = { ...record.run, status: "running", revision: record.run.revision + 1 };
      emit({ type: "run.updated", runId, revision: record.run.revision, at: fixtureTime(5) });
      return { run: record.run, reply: command === "status" ? `Run is ${record.run.status}.` : null };
    }),
    answerQuestion: (questionId, answer) => act(() => {
      for (const record of runs) {
        const question = record.questions.find((candidate) => candidate.id === questionId);
        if (!question) continue;
        if (question.status !== "open") throw new ControlTowerRequestError("already_answered", 409);
        const answered = { ...question, status: "answered" as const, answer, answeredVia: "control_tower" as const, answeredBy: "user:hamed", revision: question.revision + 1 };
        record.questions = record.questions.map((candidate) => candidate.id === questionId ? answered : candidate);
        emit({ type: "question.updated", runId: record.run.id, questionId, at: fixtureTime(5) });
        return answered;
      }
      throw new ControlTowerRequestError("not_found", 404);
    }),
    createTask: () => act(() => ({ taskId: `task_fixturenew${nextId++}` })),
    getMetrics: (query = {}) => act(() => options.demo ? {
      factoryId: query.factoryId ?? null, windowDays: query.windowDays ?? 7, runs: 23, mergedClean: 14, mergedRework: 5, closedUnmerged: 2,
      mergedCleanRate: 14 / 21, costPerMergedPr: [{ basis: "api_equivalent" as const, costUsd: 6.4, mergedPrs: 19 }],
      assignToPrMedianMinutes: 38, cycleTimeMedianMinutes: 41, interventionsPerRun: 0.8,
    } : ({
      factoryId: query.factoryId ?? null, windowDays: query.windowDays ?? 7, runs: runs.length, mergedClean: 1, mergedRework: 0, closedUnmerged: 0,
      mergedCleanRate: runs.length ? 1 : null, costPerMergedPr: runs.length ? [{ basis: "metered" as const, costUsd: 4.1, mergedPrs: 1 }] : [],
      assignToPrMedianMinutes: null, cycleTimeMedianMinutes: runs.length ? 41 : null, interventionsPerRun: null,
    })),
    listEmployees: () => act(() => employees),
    hireEmployee: (input) => act(() => {
      requireOwner();
      const employee = fixtureEmployee({
        id: `emp_fixturehire${nextId++}`, name: input.name, local: input.local ?? false, accessSource: input.accessSource,
        status: "provisioning", runtimeSlot: input.local ? "primary" : `factory-${input.name.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
        roles: input.roles.map((pin) => ({ roleId: pin.roleId, roleVersion: pin.roleVersion ?? 1 })), title: input.title?.trim() || null,
      });
      employees = [...employees, employee];
      emit({ type: "employee.updated", employeeId: employee.id, revision: 1, at: fixtureTime(0) });
      if (options.demo) {
        // Design review: walk the new hire through onboarding so the live card can be seen.
        setTimeout(() => setEmployeeStatus(employee.id, input.local || input.accessSource === "matrix_ai" ? "ready" : "needs_login"), 2500);
        if (input.accessSource === "own_login" && !input.local) setTimeout(() => setEmployeeStatus(employee.id, "ready"), 9000);
      }
      return employee;
    }),
    pinRole: (employeeId, input) => act(() => {
      requireOwner();
      const employee = findEmployee(employeeId);
      if (employee.revision !== input.baseRevision) throw new ControlTowerRequestError("revision_conflict", 409);
      return replaceEmployee({
        ...employee, revision: employee.revision + 1,
        roles: employee.roles.map((role) => role.roleId === input.roleId ? { ...role, roleVersion: input.roleVersion } : role),
      });
    }),
    retireEmployee: (employeeId, baseRevision) => act(() => {
      requireOwner();
      const employee = findEmployee(employeeId);
      if (employee.revision !== baseRevision) throw new ControlTowerRequestError("revision_conflict", 409);
      return replaceEmployee({ ...employee, status: "retired", retiredAt: fixtureTime(10), revision: employee.revision + 1 });
    }),
    updateEmployeeIdentity: (employeeId, baseRevision, input) => act(() => {
      requireOwner();
      const employee = findEmployee(employeeId);
      if (employee.revision !== baseRevision) throw new ControlTowerRequestError("revision_conflict", 409);
      return replaceEmployee({
        ...employee, revision: employee.revision + 1,
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.title !== undefined ? { title: input.title?.trim() || null } : {}),
        ...(input.bio !== undefined ? { bio: input.bio?.trim() || null } : {}),
        ...(input.signatureStyle !== undefined ? { signatureStyle: input.signatureStyle } : {}),
      });
    }),
    uploadEmployeeAvatar: async (employeeId, image) => {
      const bytes = new Uint8Array(await image.slice(0, 16).arrayBuffer());
      const etag = await etagOf(image);
      return act(() => {
        requireOwner();
        const employee = findEmployee(employeeId);
        if (image.size > FACTORY_AVATAR_MAX_BYTES) throw new ControlTowerRequestError("payload_too_large", 413);
        if (!sniffAvatarType(bytes)) throw new ControlTowerRequestError("avatar_invalid", 400);
        dropAvatar(employee);
        avatars.set(etag, image);
        while (avatars.size > FIXTURE_AVATAR_MAX) avatars.delete(avatars.keys().next().value as string);
        return replaceEmployee({ ...employee, revision: employee.revision + 1, avatar: { kind: "uploaded", etag, slackReady: true } });
      });
    },
    removeEmployeeAvatar: (employeeId) => act(() => {
      requireOwner();
      const employee = findEmployee(employeeId);
      dropAvatar(employee);
      return replaceEmployee({ ...employee, revision: employee.revision + 1, avatar: { kind: "generated" } });
    }),
    loadEmployeeAvatar: (_employeeId, etag) => act(() => avatars.get(etag) ?? demoAvatarImage(etag)),
    getLinkedAccounts: () => act(() => linked),
    setGithubLink: (userId, login) => act(() => {
      const person = findPerson(userId);
      if (!person.canEdit) throw new ControlTowerRequestError("forbidden", 403);
      if (login && linked.people.some((other) => other.userId !== userId && other.github.login?.toLowerCase() === login.toLowerCase())) {
        throw new ControlTowerRequestError("link_taken", 409);
      }
      // Fixture rule: a login with "readonly" in it has no write access.
      const status = !login ? "not_linked" as const : /readonly/i.test(login) ? "no_write" as const : "writer" as const;
      return replacePerson({ ...person, github: { status, login } });
    }),
    setLinearLink: (userId, email) => act(() => {
      requireOwner();
      const person = findPerson(userId);
      if (!email) return replacePerson({ ...person, linear: { status: "not_matched", displayName: null } });
      if (/unknown/i.test(email)) throw new ControlTowerRequestError("link_not_found", 404);
      return replacePerson({ ...person, linear: { status: "manual", displayName: email.split("@")[0]! } });
    }),
    listFiles: (kind) => act(() => [...files.values()].filter((record) => record.summary.kind === kind).map((record) => record.summary)),
    getFile: (kind, id, version) => act((): FactoryFileDetail => {
      const record = findFile(kind, id);
      const index = (version ?? record.contents.length) - 1;
      if (index < 0 || index >= record.contents.length) throw new ControlTowerRequestError("version_not_found", 404);
      return { summary: record.summary, content: record.contents[index]!, invalidContent: null };
    }),
    listVersions: (kind, id) => act(() => [...findFile(kind, id).versions].reverse()),
    diff: (kind, id, a, b) => act(() => {
      const record = findFile(kind, id);
      const left = record.contents[a - 1];
      const right = record.contents[b - 1];
      if (left === undefined || right === undefined) throw new ControlTowerRequestError("version_not_found", 404);
      return { a, b, diff: `--- v${a}\n+++ v${b}\n-${left.trim().split("\n").at(-1)}\n+${right.trim().split("\n").at(-1)}\n` };
    }),
    restore: (kind, id, version, baseVersion) => act(() => {
      requireOwner();
      const record = findFile(kind, id);
      if (baseVersion !== undefined && baseVersion !== record.contents.length) throw new ControlTowerRequestError("revision_conflict", 409);
      const content = record.contents[version - 1];
      if (content === undefined) throw new ControlTowerRequestError("version_not_found", 404);
      const next = record.contents.length + 1;
      record.contents.push(content);
      record.versions.push(fixtureVersion(next, `Restore v${version}`));
      record.summary = { ...record.summary, version: next };
      emit({ type: "files.updated", kind, id, version: next, at: fixtureTime(10) });
      return { version: next, summary: record.summary };
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
