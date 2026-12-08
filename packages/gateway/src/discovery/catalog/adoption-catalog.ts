import { PlaybookSchema, ReadinessQuestionSchema, type Playbook, type ReadinessQuestion } from "@matrix-os/contracts/discovery";

/**
 * R29 readiness questions (12): eleven ported from finna-discovery's assessment
 * (services/adoption-hub/assessment.ts, two per area, one for governance) plus a new
 * "AI use policy" question that drives the Governance cap. R30 playbooks (11 in 5
 * categories): six ported from finna's playbooks.ts, five new.
 */
const QUESTIONS: unknown[] = [
 {
  "id": "q17",
  "area": "strategy",
  "question": "What are your primary goals for AI adoption?",
  "type": "multiple",
  "weight": 1,
  "options": [
   {
    "value": "efficiency",
    "label": "Improve operational efficiency",
    "score": 20
   },
   {
    "value": "innovation",
    "label": "Drive innovation",
    "score": 25
   },
   {
    "value": "cost",
    "label": "Reduce costs",
    "score": 15
   },
   {
    "value": "experience",
    "label": "Enhance customer experience",
    "score": 20
   },
   {
    "value": "competitive",
    "label": "Competitive advantage",
    "score": 25
   },
   {
    "value": "compliance",
    "label": "Compliance/risk management",
    "score": 15
   }
  ],
  "source": "ported"
 },
 {
  "id": "q18",
  "area": "strategy",
  "question": "Does your organization have an AI strategy?",
  "type": "single",
  "weight": 2,
  "options": [
   {
    "value": "formal",
    "label": "Formal AI strategy with roadmap",
    "score": 30
   },
   {
    "value": "developing",
    "label": "Strategy in development",
    "score": 25
   },
   {
    "value": "informal",
    "label": "Informal plans",
    "score": 15
   },
   {
    "value": "none",
    "label": "No AI strategy",
    "score": 5
   }
  ],
  "source": "ported"
 },
 {
  "id": "q5",
  "area": "data",
  "question": "How is your organization's data currently organized?",
  "type": "single",
  "weight": 1.5,
  "options": [
   {
    "value": "centralized",
    "label": "Centralized data warehouse/lake",
    "score": 30
   },
   {
    "value": "structured",
    "label": "Multiple structured databases",
    "score": 25
   },
   {
    "value": "siloed",
    "label": "Siloed across departments",
    "score": 10
   },
   {
    "value": "unstructured",
    "label": "Mostly unstructured/files",
    "score": 5
   }
  ],
  "source": "ported"
 },
 {
  "id": "q6",
  "area": "data",
  "question": "What is the quality of your organization's documentation?",
  "type": "single",
  "weight": 1,
  "options": [
   {
    "value": "comprehensive",
    "label": "Comprehensive and up-to-date",
    "score": 30
   },
   {
    "value": "good",
    "label": "Good coverage, some gaps",
    "score": 20
   },
   {
    "value": "basic",
    "label": "Basic documentation exists",
    "score": 10
   },
   {
    "value": "minimal",
    "label": "Minimal or outdated",
    "score": 5
   }
  ],
  "source": "ported"
 },
 {
  "id": "q1",
  "area": "technology",
  "question": "What collaboration tools does your organization currently use?",
  "type": "multiple",
  "weight": 1,
  "options": [
   {
    "value": "slack",
    "label": "Slack",
    "score": 20
   },
   {
    "value": "teams",
    "label": "Microsoft Teams",
    "score": 20
   },
   {
    "value": "zoom",
    "label": "Zoom",
    "score": 15
   },
   {
    "value": "google_workspace",
    "label": "Google Workspace",
    "score": 20
   },
   {
    "value": "asana",
    "label": "Asana/Monday/Notion",
    "score": 20
   },
   {
    "value": "none",
    "label": "None/Email only",
    "score": 0
   }
  ],
  "source": "ported"
 },
 {
  "id": "q2",
  "area": "technology",
  "question": "What is your organization's primary cloud infrastructure?",
  "type": "single",
  "weight": 1,
  "options": [
   {
    "value": "aws",
    "label": "AWS",
    "score": 25
   },
   {
    "value": "azure",
    "label": "Microsoft Azure",
    "score": 25
   },
   {
    "value": "gcp",
    "label": "Google Cloud",
    "score": 25
   },
   {
    "value": "hybrid",
    "label": "Hybrid/Multi-cloud",
    "score": 30
   },
   {
    "value": "on_premise",
    "label": "On-premise only",
    "score": 10
   },
   {
    "value": "none",
    "label": "No cloud infrastructure",
    "score": 0
   }
  ],
  "source": "ported"
 },
 {
  "id": "q11",
  "area": "people",
  "question": "What is your organization's size?",
  "type": "single",
  "weight": 0.5,
  "options": [
   {
    "value": "startup",
    "label": "1-50 employees",
    "score": 15
   },
   {
    "value": "small",
    "label": "51-200 employees",
    "score": 20
   },
   {
    "value": "medium",
    "label": "201-1000 employees",
    "score": 25
   },
   {
    "value": "large",
    "label": "1001-5000 employees",
    "score": 25
   },
   {
    "value": "enterprise",
    "label": "5000+ employees",
    "score": 20
   }
  ],
  "source": "ported"
 },
 {
  "id": "q12",
  "area": "people",
  "question": "What is your team's technical skill level?",
  "type": "single",
  "weight": 1.5,
  "options": [
   {
    "value": "advanced",
    "label": "Advanced - dedicated tech teams",
    "score": 30
   },
   {
    "value": "intermediate",
    "label": "Intermediate - tech-savvy users",
    "score": 25
   },
   {
    "value": "basic",
    "label": "Basic - standard office skills",
    "score": 15
   },
   {
    "value": "limited",
    "label": "Limited technical background",
    "score": 5
   }
  ],
  "source": "ported"
 },
 {
  "id": "q10",
  "area": "governance",
  "question": "Have you experienced any AI implementation failures?",
  "type": "single",
  "weight": 1,
  "options": [
   {
    "value": "none",
    "label": "No failures",
    "score": 25
   },
   {
    "value": "minor",
    "label": "Minor issues, quickly resolved",
    "score": 20
   },
   {
    "value": "some",
    "label": "Some failed projects",
    "score": 10
   },
   {
    "value": "major",
    "label": "Major failures impacting adoption",
    "score": 5
   }
  ],
  "source": "ported"
 },
 {
  "id": "q8",
  "area": "adoption",
  "question": "What AI tools is your organization currently using?",
  "type": "multiple",
  "weight": 1,
  "options": [
   {
    "value": "chatgpt",
    "label": "ChatGPT/Claude",
    "score": 20
   },
   {
    "value": "copilot",
    "label": "GitHub Copilot/coding assistants",
    "score": 25
   },
   {
    "value": "automation",
    "label": "Process automation (Zapier, etc.)",
    "score": 20
   },
   {
    "value": "analytics",
    "label": "AI-powered analytics",
    "score": 25
   },
   {
    "value": "custom",
    "label": "Custom AI/ML solutions",
    "score": 30
   },
   {
    "value": "none",
    "label": "None",
    "score": 0
   }
  ],
  "source": "ported"
 },
 {
  "id": "q9",
  "area": "adoption",
  "question": "How widespread is AI usage in your organization?",
  "type": "single",
  "weight": 1.5,
  "options": [
   {
    "value": "org_wide",
    "label": "Organization-wide adoption",
    "score": 30
   },
   {
    "value": "multiple_teams",
    "label": "Multiple teams using AI",
    "score": 25
   },
   {
    "value": "few_teams",
    "label": "A few teams experimenting",
    "score": 15
   },
   {
    "value": "individual",
    "label": "Individual use only",
    "score": 10
   },
   {
    "value": "none",
    "label": "No AI usage",
    "score": 0
   }
  ],
  "source": "ported"
 },
 {
  "id": "ai_policy",
  "area": "governance",
  "question": "Do you have a written policy for how people may use AI at work?",
  "type": "single",
  "weight": 1,
  "options": [
   {
    "value": "none",
    "label": "No",
    "score": 0
   },
   {
    "value": "draft",
    "label": "A draft or informal guidance",
    "score": 2
   },
   {
    "value": "published",
    "label": "Yes, published and known",
    "score": 4
   }
  ],
  "source": "new"
 }
];
const PLAYBOOKS: unknown[] = [
 {
  "id": "getting-started-with-ai-adoption",
  "title": "Getting Started with AI Adoption",
  "description": "A step-by-step guide to begin your AI adoption journey. Learn how to assess your current state, identify opportunities, and build a roadmap.",
  "category": "getting_started",
  "source": "ported",
  "steps": [
   {
    "title": "Assess Current State",
    "description": "Complete the AI Readiness Assessment to understand your organization's current capabilities and gaps.",
    "checklist": [
     "Complete AI Readiness Assessment",
     "Review maturity scores across all dimensions",
     "Identify top 3 weakest areas"
    ]
   },
   {
    "title": "Identify Quick Wins",
    "description": "Look for automation opportunities that are low-risk, high-impact, and can be implemented quickly to build momentum.",
    "checklist": [
     "Review automation library for easy implementations",
     "Survey employees about pain points",
     "Select 2-3 quick win opportunities"
    ]
   },
   {
    "title": "Build Your Roadmap",
    "description": "Create a phased approach to AI adoption that balances quick wins with longer-term strategic initiatives.",
    "checklist": [
     "Define 30-60-90 day goals",
     "Assign ownership for each initiative",
     "Set up regular review cadence"
    ]
   }
  ]
 },
 {
  "id": "building-your-ai-strategy",
  "title": "Building Your AI Strategy",
  "description": "Develop a comprehensive AI strategy that aligns with your business objectives and creates sustainable competitive advantage.",
  "category": "getting_started",
  "source": "ported",
  "steps": [
   {
    "title": "Define Your Vision",
    "description": "Articulate what AI success looks like for your organization in 1, 3, and 5 years.",
    "checklist": [
     "Draft AI vision statement",
     "Get executive sponsorship",
     "Socialize vision with key stakeholders"
    ]
   },
   {
    "title": "Identify Use Cases",
    "description": "Map out specific use cases across your organization where AI can create value.",
    "checklist": [
     "Conduct use case workshops with each department",
     "Create prioritized use case backlog",
     "Define success criteria for top 5 use cases"
    ]
   },
   {
    "title": "Plan Resource Investment",
    "description": "Determine the budget, talent, and technology investments needed to execute your strategy.",
    "checklist": [
     "Create initial budget estimate",
     "Identify skill gaps and hiring needs",
     "Evaluate technology platform options"
    ]
   }
  ]
 },
 {
  "id": "change-management-for-ai",
  "title": "Change Management for AI",
  "description": "Successfully manage the human side of AI adoption. Address concerns, build buy-in, and create a culture that embraces AI.",
  "category": "change_management",
  "source": "ported",
  "steps": [
   {
    "title": "Understand Stakeholder Concerns",
    "description": "Identify and address the concerns different stakeholders may have about AI adoption.",
    "checklist": [
     "Conduct stakeholder analysis",
     "Hold listening sessions or surveys",
     "Document common concerns and questions"
    ]
   },
   {
    "title": "Communicate Transparently",
    "description": "Develop clear, honest communication about AI initiatives and their impact on roles.",
    "checklist": [
     "Create communication plan",
     "Develop FAQ document",
     "Schedule regular town halls or updates"
    ]
   },
   {
    "title": "Build Champions Network",
    "description": "Identify and empower AI champions across the organization to drive adoption from within.",
    "checklist": [
     "Identify 2-3 champions per department",
     "Develop champion training program",
     "Set up regular champion meetings"
    ]
   },
   {
    "title": "Invest in Training",
    "description": "Ensure employees have the skills and knowledge to work effectively with AI tools.",
    "checklist": [
     "Assess current skill levels",
     "Develop role-specific training paths",
     "Create self-service learning resources"
    ]
   }
  ]
 },
 {
  "id": "evaluating-ai-solutions",
  "title": "Evaluating AI Solutions",
  "description": "A framework for evaluating and selecting AI tools and vendors. Make informed decisions that align with your needs.",
  "category": "evaluation",
  "source": "ported",
  "steps": [
   {
    "title": "Define Requirements",
    "description": "Clearly document your functional, technical, and business requirements.",
    "checklist": [
     "Create requirements document",
     "Get stakeholder sign-off on requirements",
     "Prioritize requirements by importance"
    ]
   },
   {
    "title": "Research Options",
    "description": "Survey the market to identify potential solutions that meet your requirements.",
    "checklist": [
     "Create long list of potential vendors",
     "Review demos and documentation",
     "Narrow to 3-5 finalists"
    ]
   },
   {
    "title": "Conduct Proof of Concept",
    "description": "Test finalist solutions in a controlled environment with real data.",
    "checklist": [
     "Create POC evaluation criteria",
     "Set up test environment",
     "Document results and learnings"
    ]
   },
   {
    "title": "Make Decision",
    "description": "Synthesize findings and make a well-informed vendor selection decision.",
    "checklist": [
     "Create comparison matrix",
     "Calculate ROI for each option",
     "Present recommendation to decision makers"
    ]
   }
  ]
 },
 {
  "id": "scaling-ai-across-the-organization",
  "title": "Scaling AI Across the Organization",
  "description": "Move from successful pilots to organization-wide AI adoption. Learn how to scale effectively while maintaining quality.",
  "category": "scaling",
  "source": "ported",
  "steps": [
   {
    "title": "Document Learnings",
    "description": "Capture and codify learnings from successful pilots to enable replication.",
    "checklist": [
     "Conduct pilot retrospectives",
     "Create implementation playbooks",
     "Document best practices"
    ]
   },
   {
    "title": "Build Shared Infrastructure",
    "description": "Establish shared platforms, tools, and processes that enable efficient scaling.",
    "checklist": [
     "Define technology standards",
     "Set up shared environments",
     "Create developer/user documentation"
    ]
   },
   {
    "title": "Create Center of Excellence",
    "description": "Establish a team that provides expertise, resources, and governance for AI initiatives.",
    "checklist": [
     "Define CoE charter and scope",
     "Assign initial team members",
     "Create service catalog"
    ]
   },
   {
    "title": "Roll Out Systematically",
    "description": "Expand AI capabilities across the organization in a controlled manner.",
    "checklist": [
     "Create rollout roadmap",
     "Define success metrics by area",
     "Establish feedback mechanisms"
    ]
   }
  ]
 },
 {
  "id": "ai-governance-framework",
  "title": "AI Governance Framework",
  "description": "Establish governance structures and processes to ensure responsible, ethical, and compliant AI usage.",
  "category": "governance",
  "source": "ported",
  "steps": [
   {
    "title": "Define Governance Principles",
    "description": "Establish the foundational principles that will guide AI development and use.",
    "checklist": [
     "Draft AI principles document",
     "Get leadership endorsement",
     "Communicate principles organization-wide"
    ]
   },
   {
    "title": "Establish Review Processes",
    "description": "Create processes for reviewing and approving AI use cases and implementations.",
    "checklist": [
     "Define risk classification framework",
     "Create review board composition",
     "Establish review cadence and process"
    ]
   },
   {
    "title": "Implement Monitoring",
    "description": "Set up systems to monitor AI systems for performance, bias, and compliance.",
    "checklist": [
     "Identify monitoring requirements",
     "Implement monitoring dashboards",
     "Define escalation procedures"
    ]
   },
   {
    "title": "Create Policies",
    "description": "Develop specific policies covering AI data use, model deployment, and incident response.",
    "checklist": [
     "Draft key policy documents",
     "Get stakeholder review and approval",
     "Publish and communicate policies"
    ]
   }
  ]
 },
 {
  "id": "write-an-ai-use-policy",
  "title": "Write an AI use policy",
  "description": "A one-page policy people actually read: what AI may be used for, what data stays out, and who to ask.",
  "category": "governance",
  "source": "new",
  "steps": [
   {
    "title": "Agree the scope",
    "description": "Decide which tools and which kinds of work the policy covers.",
    "checklist": [
     "List the AI tools people already use",
     "Name the data that must never be pasted into them",
     "Pick an owner for questions"
    ]
   },
   {
    "title": "Write one page",
    "description": "Short rules in plain words, with examples of allowed and not allowed.",
    "checklist": [
     "Three things you may do",
     "Three things you may not do",
     "Who reviews AI output before it leaves the company"
    ]
   },
   {
    "title": "Publish and repeat",
    "description": "Share it where people work and revisit it every quarter.",
    "checklist": [
     "Post it in the team space",
     "Walk through it in a team meeting",
     "Set a review date"
    ]
   }
  ]
 },
 {
  "id": "run-a-two-week-pilot",
  "title": "Run a two-week pilot",
  "description": "Test one automation on real work for two weeks, with a success measure agreed up front.",
  "category": "evaluation",
  "source": "new",
  "steps": [
   {
    "title": "Pick one process",
    "description": "Choose a quick win from Opportunities with evidence behind it.",
    "checklist": [
     "Name the process owner",
     "Write the success measure in one sentence",
     "Record today's baseline time"
    ]
   },
   {
    "title": "Run it in draft mode",
    "description": "The automation prepares work; a person approves every step.",
    "checklist": [
     "Turn on draft-only connectors",
     "Log every hand-back",
     "Check in after three days"
    ]
   },
   {
    "title": "Decide",
    "description": "Keep, change or stop, based on the measure.",
    "checklist": [
     "Compare against the baseline",
     "Write down what changed",
     "Move the project on the board"
    ]
   }
  ]
 },
 {
  "id": "bring-the-team-along",
  "title": "Bring the team along",
  "description": "Help people see what changes for them, and give them a say before anything goes live.",
  "category": "change_management",
  "source": "new",
  "steps": [
   {
    "title": "Explain why",
    "description": "Share the problem in the team's words, with the evidence.",
    "checklist": [
     "Show the quotes behind the finding",
     "Say what will not change",
     "Name who to ask"
    ]
   },
   {
    "title": "Involve the people who do the work",
    "description": "Let them shape the pilot and the checks.",
    "checklist": [
     "Invite two people to the pilot",
     "Ask what could go wrong",
     "Agree how to hand work back"
    ]
   },
   {
    "title": "Celebrate the time saved",
    "description": "Make the result visible.",
    "checklist": [
     "Share the measured hours saved",
     "Thank the pilot group",
     "Ask what to automate next"
    ]
   }
  ]
 },
 {
  "id": "score-your-opportunities",
  "title": "Score your opportunities",
  "description": "Rank ideas by impact, effort and evidence so the first projects are the right ones.",
  "category": "evaluation",
  "source": "new",
  "steps": [
   {
    "title": "Gather the candidates",
    "description": "Turn findings into ideas in Opportunities.",
    "checklist": [
     "Make an idea from each key finding",
     "Add ideas from the team",
     "Link the evidence"
    ]
   },
   {
    "title": "Score them",
    "description": "Set impact and effort, and add hours per week where you know them.",
    "checklist": [
     "Agree what high impact means here",
     "Estimate effort with the people who do the work",
     "Mark which numbers are estimates"
    ]
   },
   {
    "title": "Pick the first two",
    "description": "Quick wins first, with at least one measured source.",
    "checklist": [
     "Choose two quick wins",
     "Write the assumption to test first",
     "Make them projects"
    ]
   }
  ]
 },
 {
  "id": "measure-what-an-automation-saved",
  "title": "Measure what an automation saved",
  "description": "Count what a live automation handles and turn it into hours saved you can show.",
  "category": "scaling",
  "source": "new",
  "steps": [
   {
    "title": "Set the baseline",
    "description": "Know how long the work took before.",
    "checklist": [
     "Time ten cases by hand",
     "Record the median",
     "Note the exceptions"
    ]
   },
   {
    "title": "Track every week",
    "description": "Handled cases, hand-backs and failures.",
    "checklist": [
     "Count handled cases",
     "Count hand-backs",
     "Count failures"
    ]
   },
   {
    "title": "Report and widen",
    "description": "Share the result and decide where to use it next.",
    "checklist": [
     "Share hours saved per week",
     "Review hand-backs with the team",
     "Pick the next team to widen to"
    ]
   }
  ]
 }
];

export const READINESS_QUESTIONS: readonly ReadinessQuestion[] = QUESTIONS.map((q) => ReadinessQuestionSchema.parse(q));
export const PLAYBOOKS_CATALOGUE: readonly Playbook[] = PLAYBOOKS.map((p) => PlaybookSchema.parse(p));
