import { AutomationPatternSchema, type AutomationPattern } from "@matrix-os/contracts/discovery";

/**
 * R28 automation patterns, ported from finna-discovery `SEED_PATTERNS`
 * (apps/api/src/services/adoption-hub/automations.ts). Reference patterns, not measured
 * results. The header count is this list's length; Figma's "42" waits on new content (spec Risk 9).
 */
const RAW: unknown[] = [
 {
  "id": "client-document-requests-and-reminders",
  "title": "Client document requests and reminders",
  "description": "Send a standard document request when a period closes and follow up on what is still missing on a fixed schedule, instead of chasing by hand.",
  "category": "finance",
  "difficulty": "easy",
  "benefit": "high",
  "overview": "Fits recurring client work such as month-end close, VAT returns and annual accounts, where consultants wait on clients for bank statements, receipts and invoices.",
  "sequence": [
   "Agree a standard request list per client type",
   "Agree the reminder schedule and the point where a person takes over",
   "Connect the request list to the client portal or email tool",
   "Pilot with one team for one close cycle",
   "Compare chasing effort and close timing against the baseline"
  ],
  "pilotChecks": [
   "A person handles unusual requests and takes over when a client has not responded after the last automated reminder.",
   "Most missing documents are routine and need no judgement",
   "Clients respond to a structured request at least as well as to a personal email"
  ],
  "tools": [
   "Client portal",
   "Practice management system",
   "Email"
  ],
  "matchTerms": [
   "missing document",
   "reminder",
   "chase",
   "chasing",
   "document request",
   "request documents",
   "client documents",
   "client document",
   "document intake",
   "documents from the client"
  ],
  "source": "ported"
 },
 {
  "id": "standard-close-checklist-with-status-tracking",
  "title": "Standard close checklist with status tracking",
  "description": "One shared checklist per close with an owner and a status for each step, replacing personal lists and spreadsheets.",
  "category": "operations",
  "difficulty": "easy",
  "benefit": "medium",
  "overview": "Often the step to take before automating anything: it makes the process the same across teams and shows where time actually goes.",
  "sequence": [
   "Compare how each team runs the close today",
   "Agree one checklist with owners and due days",
   "Put it in a shared tool with a status per client",
   "Review after two closes and adjust"
  ],
  "pilotChecks": [
   "People still own every step. The checklist makes ownership and status visible.",
   "Teams can agree one way of working for the shared steps",
   "Differences between teams are habit rather than client need"
  ],
  "tools": [
   "Practice management system"
  ],
  "matchTerms": [
   "checklist",
   "personal spreadsheet",
   "spreadsheet",
   "completeness",
   "month-end",
   "month end",
   "close"
  ],
  "source": "ported"
 },
 {
  "id": "supplier-invoice-capture-and-coding",
  "title": "Supplier invoice capture and coding",
  "description": "Read supplier invoices from email or scans, extract the key fields and propose account coding for a person to confirm.",
  "category": "finance",
  "difficulty": "medium",
  "benefit": "high",
  "overview": "Fits teams that key in supplier invoices by hand or re-type data from PDFs into the ledger.",
  "sequence": [
   "Collect a sample of real invoices across suppliers and formats",
   "Set up capture from the invoice inbox or scanner",
   "Map extracted fields to the ledger and agree coding rules",
   "Run in parallel with manual entry and compare",
   "Switch to review-only once accuracy is acceptable"
  ],
  "pilotChecks": [
   "People confirm coding until accuracy is proven on your own invoice mix. Exceptions always go to a person.",
   "Invoice volume is high enough to justify setup",
   "Coding follows rules that can be written down"
  ],
  "tools": [
   "Invoice capture (OCR) service",
   "Accounting system"
  ],
  "matchTerms": [
   "invoice",
   "supplier",
   "coding",
   "scan",
   "ocr",
   "data entry",
   "manual entry",
   "key in",
   "re-type",
   "retype"
  ],
  "source": "ported"
 },
 {
  "id": "invoice-approval-routing",
  "title": "Invoice approval routing",
  "description": "Route each invoice to the right approver by rule, remind approvers who have not responded, and record who approved what and when.",
  "category": "finance",
  "difficulty": "easy",
  "benefit": "medium",
  "overview": "Fits approval flows run by email or by walking paper around, where invoices wait without anyone knowing where they are.",
  "sequence": [
   "List approvers and limits per cost centre",
   "Configure routing and reminders",
   "Pilot on one entity or client",
   "Track time from receipt to approval"
  ],
  "pilotChecks": [
   "Approvers still decide. Unclear cases go to the finance team rather than a default approver.",
   "Approval rules are stable and known"
  ],
  "tools": [
   "Accounting system"
  ],
  "matchTerms": [
   "approval",
   "approve",
   "approver",
   "sign-off",
   "sign off",
   "authoris",
   "authoriz"
  ],
  "source": "ported"
 },
 {
  "id": "bank-reconciliation-matching",
  "title": "Bank reconciliation matching",
  "description": "Match bank transactions to ledger entries by rule and suggest matches for the rest, leaving only true exceptions for a person.",
  "category": "finance",
  "difficulty": "medium",
  "benefit": "high",
  "overview": "Fits teams that reconcile bank accounts line by line each period, especially for clients with many small transactions.",
  "sequence": [
   "Confirm bank feeds are available for the clients in scope",
   "Write matching rules for the most common transaction types",
   "Review suggested matches for one period",
   "Extend rules where suggestions were consistently right"
  ],
  "pilotChecks": [
   "People resolve unmatched items and approve the reconciliation.",
   "Bank feeds are available and reliable for the clients in scope"
  ],
  "tools": [
   "Accounting system"
  ],
  "matchTerms": [
   "reconcile",
   "reconciliation",
   "bank statement",
   "bank transaction",
   "matching"
  ],
  "source": "ported"
 },
 {
  "id": "exception-triage-with-human-review",
  "title": "Exception triage with human review",
  "description": "Sort incoming exceptions into routine cases with a known rule and cases that need judgement, and send each to the right person with context.",
  "category": "operations",
  "difficulty": "hard",
  "benefit": "medium",
  "overview": "Fits processes where exceptions are handled case by case by phone or email and end up with a team lead without a clear rule.",
  "sequence": [
   "Catalogue the exception types seen in interviews and cases",
   "Agree an owner and a rule for each type",
   "Route routine types automatically, the rest to the owner",
   "Review the catalogue after each close"
  ],
  "pilotChecks": [
   "Every non-routine exception stays with a named person.",
   "A small number of exception types covers most cases",
   "Owners for each exception type can be agreed"
  ],
  "tools": [
   "Practice management system"
  ],
  "matchTerms": [
   "exception",
   "escalat",
   "judgement",
   "judgment",
   "edge case",
   "case by case",
   "without a clear rule"
  ],
  "source": "ported"
 },
 {
  "id": "payroll-input-collection-and-checks",
  "title": "Payroll input collection and checks",
  "description": "Collect payroll changes from clients in a structured form and compare them with the previous period before the pay run.",
  "category": "payroll",
  "difficulty": "medium",
  "benefit": "medium",
  "overview": "Fits payroll teams that receive changes by email in free text and re-key them, with late changes after cutoff.",
  "sequence": [
   "Agree the input form and cutoff per client",
   "Collect inputs through the form instead of email",
   "Flag changes that differ from last period",
   "Review flags before the pay run"
  ],
  "pilotChecks": [
   "Payroll specialists approve every unusual change before the run.",
   "Clients will use a form instead of email"
  ],
  "tools": [
   "Payroll system"
  ],
  "matchTerms": [
   "payroll",
   "salary",
   "salaries",
   "timesheet",
   "absence",
   "pay run",
   "cutoff"
  ],
  "source": "ported"
 },
 {
  "id": "client-query-triage",
  "title": "Client query triage",
  "description": "Classify incoming client emails in shared inboxes by topic and urgency and route them to the responsible consultant.",
  "category": "client_service",
  "difficulty": "medium",
  "benefit": "medium",
  "overview": "Fits teams that share an inbox and lose time working out who should answer which client, or find urgent requests late.",
  "sequence": [
   "Agree topics and urgency levels from a sample of real emails",
   "Route by rule, with a person checking classifications at first",
   "Measure response time before and after"
  ],
  "pilotChecks": [
   "Consultants answer every query; triage only decides who sees it first.",
   "A short topic list covers most client emails"
  ],
  "tools": [
   "Shared mailbox"
  ],
  "matchTerms": [
   "shared inbox",
   "client question",
   "client queries",
   "query",
   "queries",
   "forwards",
   "forwarded"
  ],
  "source": "ported"
 },
 {
  "id": "meeting-notes-summarisation",
  "title": "Meeting notes summarisation",
  "description": "Summarise recorded internal meetings and send the decisions and actions to attendees.",
  "category": "productivity",
  "difficulty": "easy",
  "benefit": "low",
  "overview": "Fits internal meetings where actions get lost. Client meetings need consent first.",
  "sequence": [
   "Agree which meetings may be recorded and how attendees are told",
   "Enable transcription and summaries in the meeting tool",
   "Have the owner review and send"
  ],
  "pilotChecks": [
   "The meeting owner checks the summary before it is sent.",
   "Attendees consent to recording"
  ],
  "tools": [
   "Microsoft Teams",
   "Zoom"
  ],
  "matchTerms": [
   "meeting notes",
   "minutes",
   "meeting"
  ],
  "source": "ported"
 },
 {
  "id": "email-to-crm-data-entry",
  "title": "Email to CRM data entry",
  "description": "Extract contact details from incoming emails and create or update CRM records for a person to confirm.",
  "category": "sales",
  "difficulty": "easy",
  "benefit": "low",
  "overview": "Fits sales or onboarding teams that copy contact details from email into a CRM by hand.",
  "sequence": [
   "Connect the mailbox and the CRM",
   "Define which emails create or update records",
   "Review created records for the first weeks"
  ],
  "pilotChecks": [
   "A person confirms new records before they are created.",
   "Contact details arrive in a consistent format"
  ],
  "tools": [
   "CRM"
  ],
  "matchTerms": [
   "crm",
   "contact details",
   "client records"
  ],
  "source": "ported"
 },
 {
  "id": "employee-onboarding-workflow",
  "title": "Employee onboarding workflow",
  "description": "One onboarding checklist that creates accounts, assigns training and tells the manager what is still open.",
  "category": "hr",
  "difficulty": "medium",
  "benefit": "medium",
  "overview": "Fits firms that onboard new staff often and rely on email between HR, IT and managers.",
  "sequence": [
   "Map today’s onboarding steps and owners",
   "Automate account creation for standard roles",
   "Assign training by role",
   "Notify the manager of open items"
  ],
  "pilotChecks": [
   "Managers confirm access levels before accounts are created.",
   "Standard roles cover most new hires"
  ],
  "tools": [
   "HR system",
   "Identity provider"
  ],
  "matchTerms": [
   "onboarding",
   "new hire",
   "new employee",
   "new starter"
  ],
  "source": "ported"
 }
];

export const AUTOMATION_PATTERNS: readonly AutomationPattern[] = RAW.map((p) => AutomationPatternSchema.parse(p));
