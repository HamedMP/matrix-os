import { QuestionnaireTemplateSchema, type QuestionnaireTemplate } from "@matrix-os/contracts/discovery";

/**
 * R14 team templates. Operations, Finance and General are ported from finna-discovery
 * (`apps/api/src/db/seeds/questionnaire-templates.ts`: Process discovery, Month-end close,
 * AI readiness). Sales, IT and HR are new content written for Discover (review in the B2 PR).
 */
const RAW: unknown[] = [
 {
  "id": "ops-process",
  "team": "Operations",
  "title": "Process Discovery: How Work Gets Done",
  "intro": "Map one process end to end from the people who run it: steps, tools, volumes, handoffs, exceptions, time spent, and what they would automate first. About 15 minutes.",
  "source": "ported",
  "questions": [
   {
    "id": "tenure",
    "prompt": "How long have you worked in your current role?",
    "required": true,
    "type": "single",
    "section": "Your role",
    "options": [
     "Less than 6 months",
     "6 to 12 months",
     "1 to 3 years",
     "More than 3 years"
    ],
    "allowOther": false
   },
   {
    "id": "team_purpose",
    "prompt": "In two or three sentences, what is your team responsible for?",
    "required": false,
    "type": "long",
    "section": "Your role"
   },
   {
    "id": "process_name",
    "prompt": "Which process will you describe?",
    "required": true,
    "type": "short",
    "help": "Pick one process you do regularly, for example \"supplier invoice approval\" or \"onboarding a new client\".",
    "section": "The process",
    "placeholder": "e.g. Supplier invoice approval"
   },
   {
    "id": "trigger",
    "prompt": "What starts the process?",
    "required": true,
    "type": "short",
    "help": "For example an email arrives, a date in the calendar, or a request in a ticket system.",
    "section": "The process"
   },
   {
    "id": "steps",
    "prompt": "Walk us through the steps, in order, from start to finish.",
    "required": true,
    "type": "long",
    "help": "One step per line. Say who does each step and in which system, for example \"3. I check the PO number against the ERP\".",
    "section": "The process",
    "placeholder": "1. \n2. \n3. "
   },
   {
    "id": "output",
    "prompt": "How do you know the process is finished, and who receives the result?",
    "required": false,
    "type": "short",
    "section": "The process"
   },
   {
    "id": "tools",
    "prompt": "Which tools do you use for this process?",
    "required": true,
    "type": "multi",
    "help": "Select all that apply.",
    "section": "Tools and systems",
    "options": [
     "Email",
     "Spreadsheets (Excel, Google Sheets)",
     "ERP (e.g. SAP, Oracle, NetSuite, Dynamics)",
     "CRM (e.g. Salesforce, HubSpot)",
     "Ticketing or workflow tool (e.g. ServiceNow, Jira)",
     "Document storage (e.g. SharePoint, Google Drive)",
     "Chat (e.g. Teams, Slack)",
     "Paper or printed forms"
    ],
    "allowOther": true
   },
   {
    "id": "rekeying",
    "prompt": "How often do you copy or re-type the same information between systems?",
    "required": true,
    "type": "single",
    "section": "Tools and systems",
    "options": [
     "Never",
     "Occasionally",
     "In most cases",
     "Every time"
    ],
    "allowOther": false
   },
   {
    "id": "frequency",
    "prompt": "How often do you run this process?",
    "required": true,
    "type": "single",
    "section": "Volume and time",
    "options": [
     "Several times a day",
     "Daily",
     "Weekly",
     "Monthly",
     "Quarterly or less often"
    ],
    "allowOther": false
   },
   {
    "id": "volume",
    "prompt": "Roughly how many times do you run it per month?",
    "required": false,
    "type": "number",
    "help": "A rough estimate is fine.",
    "section": "Volume and time",
    "unit": "times per month"
   },
   {
    "id": "hands_on_minutes",
    "prompt": "How many minutes of hands-on work does one run take you?",
    "required": true,
    "type": "number",
    "help": "Count only your active time, not time spent waiting for others.",
    "section": "Volume and time",
    "unit": "minutes"
   },
   {
    "id": "lead_time",
    "prompt": "How long does the process take from start to finish, including waiting?",
    "required": false,
    "type": "single",
    "section": "Volume and time",
    "options": [
     "Same day",
     "1 to 2 days",
     "3 to 5 days",
     "1 to 2 weeks",
     "Longer than 2 weeks"
    ],
    "allowOther": false
   },
   {
    "id": "handoffs",
    "prompt": "Where does the work pass to another person or team?",
    "required": true,
    "type": "long",
    "help": "Name the team or role, what you hand over, and how (email, system, meeting).",
    "section": "Handoffs and exceptions"
   },
   {
    "id": "exceptions",
    "prompt": "What goes wrong or needs special handling, and what do you do then?",
    "required": true,
    "type": "long",
    "help": "For example missing information, approvals that stall, or data that does not match.",
    "section": "Handoffs and exceptions"
   },
   {
    "id": "exception_rate",
    "prompt": "What share of cases need an exception or rework?",
    "required": false,
    "type": "single",
    "section": "Handoffs and exceptions",
    "options": [
     "Almost none (under 5%)",
     "Some (5 to 20%)",
     "Many (20 to 50%)",
     "Most (over 50%)"
    ],
    "allowOther": false
   },
   {
    "id": "frustration",
    "prompt": "How frustrating is this process for you today?",
    "required": true,
    "type": "scale",
    "section": "Pain points and ideas",
    "minLabel": "Not at all",
    "maxLabel": "Very frustrating"
   },
   {
    "id": "pain_point",
    "prompt": "What is the single most frustrating part of this process?",
    "required": true,
    "type": "long",
    "section": "Pain points and ideas"
   },
   {
    "id": "automate_first",
    "prompt": "If you could automate one step tomorrow, which would it be and why?",
    "required": true,
    "type": "long",
    "section": "Pain points and ideas"
   },
   {
    "id": "keep_manual",
    "prompt": "Is there anything that must stay manual, for example because it needs judgment, is regulated, or matters to a client relationship?",
    "required": false,
    "type": "long",
    "section": "Pain points and ideas"
   }
  ]
 },
 {
  "id": "finance-close",
  "team": "Finance",
  "title": "Month-End Close Discovery",
  "intro": "For finance and accounting teams: how the close runs today, how documents are collected and chased, where exceptions and manual work sit, and what to standardise first. About 15 minutes.",
  "source": "ported",
  "questions": [
   {
    "id": "close_role",
    "prompt": "Which best describes your role in the month-end close?",
    "required": true,
    "type": "single",
    "section": "Your role in the close",
    "options": [
     "Accountant or bookkeeper",
     "Senior accountant or team lead",
     "Controller or finance manager",
     "Payroll"
    ],
    "allowOther": true
   },
   {
    "id": "close_scope",
    "prompt": "Which entities or clients do you close?",
    "required": false,
    "type": "short",
    "help": "For example \"three Swedish subsidiaries\" or \"about 40 small business clients\".",
    "section": "Your role in the close"
   },
   {
    "id": "close_day",
    "prompt": "On which working day is your close usually complete?",
    "required": true,
    "type": "single",
    "section": "Your role in the close",
    "options": [
     "Day 1 to 3",
     "Day 4 to 5",
     "Day 6 to 8",
     "Day 9 to 10",
     "Later than day 10"
    ],
    "allowOther": false
   },
   {
    "id": "collection_method",
    "prompt": "How do you collect the documents and data you need for the close?",
    "required": true,
    "type": "single",
    "section": "Collecting documents and data",
    "options": [
     "A shared checklist or portal that clients or colleagues complete",
     "Email requests",
     "A mix of checklist and email",
     "Data arrives automatically from systems"
    ],
    "allowOther": true
   },
   {
    "id": "missing_frequency",
    "prompt": "How often is something missing when you start the close?",
    "required": true,
    "type": "single",
    "section": "Collecting documents and data",
    "options": [
     "Rarely",
     "In some months",
     "In most months",
     "Every month"
    ],
    "allowOther": false
   },
   {
    "id": "chasing",
    "prompt": "When something is missing, what triggers a reminder, how often do you chase, and when does a person need to step in?",
    "required": true,
    "type": "long",
    "section": "Collecting documents and data"
   },
   {
    "id": "chasing_hours",
    "prompt": "Roughly how many hours per month do you spend chasing missing documents or information?",
    "required": false,
    "type": "number",
    "section": "Collecting documents and data",
    "unit": "hours per month"
   },
   {
    "id": "close_steps",
    "prompt": "List the main steps of your close, in order.",
    "required": true,
    "type": "long",
    "help": "One step per line, for example bank reconciliation, accruals, intercompany, VAT, review and sign-off.",
    "section": "The close, step by step",
    "placeholder": "1. \n2. \n3. "
   },
   {
    "id": "close_systems",
    "prompt": "Which systems do you use during the close?",
    "required": true,
    "type": "multi",
    "help": "Select all that apply.",
    "section": "The close, step by step",
    "options": [
     "ERP or accounting system (e.g. Fortnox, Visma, SAP, NetSuite)",
     "Excel or Google Sheets",
     "Bank portal",
     "Invoice capture or document scanning",
     "Close or reconciliation tool (e.g. BlackLine, FloQast)",
     "Email and shared folders"
    ],
    "allowOther": true
   },
   {
    "id": "manual_journals",
    "prompt": "How many manual journal entries do you post in a typical close?",
    "required": false,
    "type": "number",
    "section": "The close, step by step",
    "unit": "entries"
   },
   {
    "id": "slow_reconciliations",
    "prompt": "Which reconciliations take the longest, and why?",
    "required": false,
    "type": "long",
    "section": "The close, step by step"
   },
   {
    "id": "review_handoff",
    "prompt": "Who reviews or approves your work, and how is it handed over?",
    "required": true,
    "type": "long",
    "section": "Review, exceptions and handoffs"
   },
   {
    "id": "close_exceptions",
    "prompt": "What are the most common exceptions or corrections, and how do you resolve them?",
    "required": true,
    "type": "long",
    "section": "Review, exceptions and handoffs"
   },
   {
    "id": "close_hours",
    "prompt": "Roughly how many hours do you personally spend on the close each month?",
    "required": true,
    "type": "number",
    "section": "Time and priorities",
    "unit": "hours per month"
   },
   {
    "id": "close_stress",
    "prompt": "How stressful is the close for you?",
    "required": false,
    "type": "scale",
    "section": "Time and priorities",
    "minLabel": "Calm",
    "maxLabel": "Very stressful"
   },
   {
    "id": "close_automate_first",
    "prompt": "Which part of the close would you automate or standardise first, and why?",
    "required": true,
    "type": "long",
    "section": "Time and priorities"
   }
  ]
 },
 {
  "id": "general-ai-readiness",
  "team": "General",
  "title": "AI Readiness: Team Pulse",
  "intro": "A short pulse for any team: current AI use, repetitive work, data access, comfort, concerns and the support people need. About 8 minutes.",
  "source": "ported",
  "questions": [
   {
    "id": "ai_frequency",
    "prompt": "How often do you use AI tools (for example ChatGPT, Microsoft Copilot or Claude) for work?",
    "required": true,
    "type": "single",
    "section": "How you use AI today",
    "options": [
     "Never",
     "A few times a month",
     "Weekly",
     "Daily"
    ],
    "allowOther": false
   },
   {
    "id": "ai_uses",
    "prompt": "What do you use them for?",
    "required": false,
    "type": "multi",
    "help": "Select all that apply.",
    "section": "How you use AI today",
    "options": [
     "Drafting or editing text",
     "Summarising documents or meetings",
     "Searching for information",
     "Analysing data or spreadsheets",
     "Writing code or formulas",
     "Translating",
     "I do not use AI tools for work"
    ],
    "allowOther": true
   },
   {
    "id": "ai_policy",
    "prompt": "Do you know what your organisation allows when you use AI tools?",
    "required": true,
    "type": "single",
    "section": "How you use AI today",
    "options": [
     "Yes, there is a clear policy and I follow it",
     "There is a policy, but I am unsure what it covers",
     "I do not know of any policy"
    ],
    "allowOther": false
   },
   {
    "id": "repetitive_share",
    "prompt": "How much of your week is repetitive work that follows clear rules?",
    "required": true,
    "type": "scale",
    "section": "Your work and data",
    "minLabel": "Very little",
    "maxLabel": "Most of it"
   },
   {
    "id": "low_value_task",
    "prompt": "Which recurring task takes the most time for the least value?",
    "required": true,
    "type": "long",
    "section": "Your work and data"
   },
   {
    "id": "findability",
    "prompt": "How easy is it to find the information you need to do your job?",
    "required": true,
    "type": "scale",
    "section": "Your work and data",
    "minLabel": "Very hard",
    "maxLabel": "Very easy"
   },
   {
    "id": "data_location",
    "prompt": "Where does most of the information you work with live?",
    "required": false,
    "type": "single",
    "section": "Your work and data",
    "options": [
     "In structured systems (ERP, CRM, HR system)",
     "In documents and spreadsheets",
     "In email and chat",
     "In people's heads"
    ],
    "allowOther": false
   },
   {
    "id": "comfort",
    "prompt": "How comfortable would you be handing a routine task to an AI assistant, if you review the result?",
    "required": true,
    "type": "scale",
    "section": "Attitude and support",
    "minLabel": "Not comfortable",
    "maxLabel": "Very comfortable"
   },
   {
    "id": "concerns",
    "prompt": "What concerns you most about using AI at work?",
    "required": true,
    "type": "multi",
    "help": "Select all that apply.",
    "section": "Attitude and support",
    "options": [
     "Accuracy and errors",
     "Data privacy and confidentiality",
     "Regulatory or compliance risk",
     "Impact on my role",
     "Lack of training",
     "Lack of time to learn",
     "No major concerns"
    ],
    "allowOther": true
   },
   {
    "id": "support",
    "prompt": "What support would help you most?",
    "required": true,
    "type": "single",
    "section": "Attitude and support",
    "options": [
     "Hands-on training with my own tasks",
     "Clear guidelines on what is allowed",
     "Approved tools that work with our systems",
     "Examples from colleagues in similar roles",
     "Time set aside to experiment"
    ],
    "allowOther": false
   },
   {
    "id": "ai_idea",
    "prompt": "Is there one idea for using AI in your team that you would like us to look at?",
    "required": false,
    "type": "long",
    "section": "Attitude and support"
   }
  ]
 },
 {
  "id": "sales-quote-to-order",
  "team": "Sales",
  "title": "Sales: From Lead to Signed Order",
  "intro": "How a lead becomes a quote and a signed order on your team: the steps, tools, waits and re-typing. About 10 minutes.",
  "source": "new",
  "questions": [
   {
    "id": "role",
    "prompt": "What is your role in sales?",
    "section": "Your role",
    "required": true,
    "type": "single",
    "options": [
     "Account executive",
     "Sales development",
     "Sales operations",
     "Sales manager",
     "Customer success"
    ],
    "allowOther": true
   },
   {
    "id": "lead_sources",
    "prompt": "Where do new leads reach you?",
    "section": "Leads",
    "required": false,
    "type": "multi",
    "options": [
     "Website form",
     "Email",
     "Phone",
     "Events",
     "Partner referral",
     "CRM assignment"
    ],
    "allowOther": true
   },
   {
    "id": "quote_steps",
    "prompt": "Walk through how you prepare a quote, step by step.",
    "section": "Quotes",
    "required": true,
    "type": "long",
    "placeholder": "1. Check the customer in the CRM 2. …"
   },
   {
    "id": "quotes_per_week",
    "prompt": "How many quotes do you prepare in a typical week?",
    "section": "Quotes",
    "required": false,
    "type": "number",
    "unit": "quotes"
   },
   {
    "id": "quote_minutes",
    "prompt": "How long does one quote take, end to end?",
    "section": "Quotes",
    "required": false,
    "type": "number",
    "unit": "minutes"
   },
   {
    "id": "approvals",
    "prompt": "Who has to approve a discount or a non-standard term, and how long does that take?",
    "section": "Approvals",
    "required": false,
    "type": "long"
   },
   {
    "id": "retyping",
    "prompt": "How often do you type the same customer details into more than one system?",
    "section": "Handoffs",
    "required": false,
    "type": "single",
    "options": [
     "Several times a day",
     "Daily",
     "Weekly",
     "Monthly",
     "Less often"
    ],
    "allowOther": false
   },
   {
    "id": "handoff_pain",
    "prompt": "How smooth is the handoff from signed order to delivery or finance?",
    "section": "Handoffs",
    "required": false,
    "type": "scale",
    "minLabel": "Painful",
    "maxLabel": "Seamless"
   },
   {
    "id": "automate_first",
    "prompt": "If one part of this could run by itself, which would you pick?",
    "section": "Wishes",
    "required": false,
    "type": "long"
   }
  ]
 },
 {
  "id": "it-requests",
  "team": "IT",
  "title": "IT: Requests, Access and Onboarding",
  "intro": "How access requests, new-hire setup and recurring IT tasks get done today, and where they wait. About 10 minutes.",
  "source": "new",
  "questions": [
   {
    "id": "role",
    "prompt": "What best describes your work?",
    "section": "Your role",
    "required": true,
    "type": "single",
    "options": [
     "Service desk",
     "Systems admin",
     "Security",
     "IT manager",
     "Developer"
    ],
    "allowOther": true
   },
   {
    "id": "request_channels",
    "prompt": "Where do requests reach you?",
    "section": "Requests",
    "required": false,
    "type": "multi",
    "options": [
     "Ticketing tool",
     "Email",
     "Chat",
     "Walk-up",
     "Phone"
    ],
    "allowOther": true
   },
   {
    "id": "requests_per_week",
    "prompt": "How many requests do you handle in a typical week?",
    "section": "Requests",
    "required": false,
    "type": "number",
    "unit": "requests"
   },
   {
    "id": "onboarding_steps",
    "prompt": "List the steps to set up a new starter, from the hire to a working laptop and accounts.",
    "section": "Onboarding",
    "required": true,
    "type": "long"
   },
   {
    "id": "onboarding_hours",
    "prompt": "How many hours of IT work does one new starter take?",
    "section": "Onboarding",
    "required": false,
    "type": "number",
    "unit": "hours"
   },
   {
    "id": "access_reviews",
    "prompt": "How are access reviews and leavers handled today?",
    "section": "Access",
    "required": false,
    "type": "long"
   },
   {
    "id": "manual_checks",
    "prompt": "How often do you copy data between admin consoles by hand?",
    "section": "Tools",
    "required": false,
    "type": "single",
    "options": [
     "Several times a day",
     "Daily",
     "Weekly",
     "Monthly",
     "Less often"
    ],
    "allowOther": false
   },
   {
    "id": "confidence",
    "prompt": "How confident are you that leavers lose access on time?",
    "section": "Access",
    "required": false,
    "type": "scale",
    "minLabel": "Not confident",
    "maxLabel": "Fully confident"
   },
   {
    "id": "automate_first",
    "prompt": "Which recurring task would you hand off first?",
    "section": "Wishes",
    "required": false,
    "type": "long"
   }
  ]
 },
 {
  "id": "hr-people-ops",
  "team": "HR",
  "title": "HR: Hiring, Onboarding and People Admin",
  "intro": "How hiring, onboarding and everyday people admin run on your team: steps, tools, approvals and waits. About 10 minutes.",
  "source": "new",
  "questions": [
   {
    "id": "role",
    "prompt": "What is your role?",
    "section": "Your role",
    "required": true,
    "type": "single",
    "options": [
     "Recruiter",
     "HR generalist",
     "People operations",
     "Payroll",
     "HR manager"
    ],
    "allowOther": true
   },
   {
    "id": "hiring_steps",
    "prompt": "From an approved role to a signed offer, what are the steps?",
    "section": "Hiring",
    "required": true,
    "type": "long"
   },
   {
    "id": "offers_per_month",
    "prompt": "How many offers do you send in a typical month?",
    "section": "Hiring",
    "required": false,
    "type": "number",
    "unit": "offers"
   },
   {
    "id": "onboarding_tasks",
    "prompt": "Which onboarding tasks do you track by hand?",
    "section": "Onboarding",
    "required": false,
    "type": "multi",
    "options": [
     "Contracts",
     "Equipment",
     "Accounts",
     "Payroll setup",
     "Training",
     "Buddy assignment"
    ],
    "allowOther": true
   },
   {
    "id": "approvals",
    "prompt": "Where do approvals wait the longest?",
    "section": "Approvals",
    "required": false,
    "type": "long"
   },
   {
    "id": "policy_questions",
    "prompt": "How often do you answer the same policy question again?",
    "section": "People admin",
    "required": false,
    "type": "single",
    "options": [
     "Several times a day",
     "Daily",
     "Weekly",
     "Monthly",
     "Less often"
    ],
    "allowOther": false
   },
   {
    "id": "data_entry",
    "prompt": "How much of your week is data entry between HR systems?",
    "section": "People admin",
    "required": false,
    "type": "scale",
    "minLabel": "Almost none",
    "maxLabel": "Most of it"
   },
   {
    "id": "automate_first",
    "prompt": "If one task could run by itself, which one?",
    "section": "Wishes",
    "required": false,
    "type": "long"
   }
  ]
 }
];

export const QUESTIONNAIRE_TEMPLATES: readonly QuestionnaireTemplate[] = RAW.map((t) => QuestionnaireTemplateSchema.parse(t));
