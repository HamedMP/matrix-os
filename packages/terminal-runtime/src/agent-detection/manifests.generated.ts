// GENERATED from Herdr's agent-detection manifests (herdrdev/herdr
// distribution/agent-detection/*.toml at fc0f99a5c54e), Apache-2.0; see NOTICE.
// Rule ids, priorities, regions and patterns are unchanged. Regenerate with
// convert_manifests.py rather than editing by hand.
/* eslint-disable */
import type { AgentDetectionManifest } from "./engine.js";

export const HERDR_DETECTION_SOURCE = "herdrdev/herdr@fc0f99a5c54e";

export const HERDR_AGENT_MANIFESTS: Readonly<Record<string, AgentDetectionManifest>> = {
 "amp": {
  "id": "amp",
  "version": "2026.07.09.1",
  "aliases": [
   "amp-local"
  ],
  "rules": [
   {
    "id": "osc_title_plugin_confirmation_blocked",
    "state": "blocked",
    "priority": 1100,
    "region": "osc_title",
    "visible_blocker": true,
    "contains": [
     "Plugin confirmation needed"
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1050,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "^[\\x{2800}-\\x{28FF}] "
    ]
   },
   {
    "id": "approval_footer",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "waiting for approval"
      ]
     },
     {
      "contains": [
       "invoke tool"
      ]
     },
     {
      "contains": [
       "run this command?"
      ]
     },
     {
      "contains": [
       "allow editing file:"
      ]
     },
     {
      "contains": [
       "allow creating file:"
      ]
     },
     {
      "contains": [
       "confirm tool call"
      ]
     },
     {
      "contains": [
       "approve"
      ],
      "any": [
       {
        "contains": [
         "allow all for this session"
        ]
       },
       {
        "contains": [
         "allow all for every session"
        ]
       },
       {
        "contains": [
         "allow file for every session"
        ]
       },
       {
        "contains": [
         "deny with feedback"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "status_footer_working",
    "state": "working",
    "priority": 200,
    "region": "bottom_non_empty_lines(5)",
    "visible_working": true,
    "line_regex": [
     "(?i)^\\s*╰\\s+\\S+\\s+(thinking|streaming|running tools|waiting)\\s+─"
    ]
   },
   {
    "id": "esc_cancel_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "esc to cancel"
    ]
   },
   {
    "id": "osc_title_idle",
    "state": "idle",
    "priority": 50,
    "region": "osc_title",
    "visible_idle": true,
    "contains": [
     " - amp - "
    ],
    "not": [
     {
      "regex": [
       "^[\\x{2800}-\\x{28FF}] "
      ]
     },
     {
      "contains": [
       "Plugin confirmation needed"
      ]
     }
    ]
   }
  ]
 },
 "agy": {
  "id": "agy",
  "version": "2026.10.05.1",
  "aliases": [
   "antigravity",
   "antigravity-cli"
  ],
  "rules": [
   {
    "id": "permission_prompt",
    "state": "blocked",
    "priority": 300,
    "region": "bottom_non_empty_lines(2)",
    "visible_blocker": true,
    "contains": [
     "navigate",
     "tab amend"
    ]
   },
   {
    "id": "question_prompt",
    "state": "blocked",
    "priority": 290,
    "region": "bottom_non_empty_lines(2)",
    "visible_blocker": true,
    "contains": [
     "navigate",
     "esc skip"
    ]
   },
   {
    "id": "trust_prompt",
    "state": "blocked",
    "priority": 280,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "do you trust the contents of this project?",
     "yes, i trust this folder",
     "enter confirm"
    ]
   },
   {
    "id": "legacy_permission_prompt",
    "state": "blocked",
    "priority": 270,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "requesting permission for:"
    ],
    "any": [
     {
      "contains": [
       "do you want to proceed?"
      ]
     },
     {
      "contains": [
       "tab amend",
       "edit command"
      ]
     }
    ]
   },
   {
    "id": "esc_cancel_footer_working",
    "state": "working",
    "priority": 110,
    "region": "bottom_non_empty_lines(2)",
    "visible_working": true,
    "regex": [
     "(?m)^\\s*─{3,}\\s*esc to cancel\\b"
    ]
   },
   {
    "id": "spinner_working",
    "state": "working",
    "priority": 100,
    "region": "bottom_non_empty_lines(12)",
    "visible_working": true,
    "line_regex": [
     "^\\s*[\\u2801-\\u28FF]+\\s+\\S"
    ]
   }
  ]
 },
 "claude": {
  "id": "claude",
  "version": "2026.10.11.1",
  "aliases": [
   "claude-code"
  ],
  "rules": [
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1100,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "^[\\x{2800}-\\x{28FF}\\x{25D0}-\\x{25D3}] "
    ]
   },
   {
    "id": "live_turn_working",
    "state": "working",
    "priority": 970,
    "region": "bottom_non_empty_lines(12)",
    "visible_working": true,
    "any": [
     {
      "line_regex": [
       "^\\s*[⏸⏵].*esc to interrupt(?:\\s|·|$)"
      ]
     },
     {
      "line_regex": [
       "^\\s*[\\x{002A}\\x{00B7}\\x{2722}\\x{2733}\\x{2736}\\x{273B}\\x{273D}]\\s+\\S.*…(?:\\s+\\(\\d+[smh](?:\\s|·)|\\s*$)"
      ]
     }
    ]
   },
   {
    "id": "background_agents_working",
    "state": "working",
    "priority": 965,
    "region": "last_non_empty_above_prompt_box",
    "visible_working": true,
    "line_regex": [
     "^\\s*[\\x{002A}\\x{00B7}\\x{2722}\\x{2736}\\x{273B}\\x{273D}]\\s+Waiting for [1-9]\\d* background agents? to finish\\s*$"
    ]
   },
   {
    "id": "background_mcp_task_working",
    "state": "working",
    "priority": 965,
    "region": "bottom_non_empty_lines(12)",
    "visible_working": true,
    "regex": [
     "(?m)^[\\x{002A}\\x{00B7}\\x{2722}\\x{2736}\\x{273B}\\x{273D}][ \\t]+\\S[^\\n]*?(?:\\n[ \\t]+[^\\n]*?){0,3}·(?:[ \\t]+|\\n[ \\t]*)[1-9]\\d*(?:[ \\t]+|\\n[ \\t]*)MCP(?:[ \\t]+|\\n[ \\t]*)tasks?(?:[ \\t]+|\\n[ \\t]*)still(?:[ \\t]+|\\n[ \\t]*)running[ \\t]*$"
    ],
    "not": [
     {
      "contains": [
       "do you want to proceed?"
      ]
     },
     {
      "contains": [
       "esc to cancel"
      ]
     },
     {
      "contains": [
       "waiting for permission"
      ]
     },
     {
      "contains": [
       "do you want to allow this connection?"
      ]
     },
     {
      "contains": [
       "tab to amend"
      ]
     },
     {
      "contains": [
       "ctrl+e to explain"
      ]
     }
    ]
   },
   {
    "id": "btw_overlay_working",
    "state": "working",
    "priority": 975,
    "region": "bottom_non_empty_lines(5)",
    "visible_working": true,
    "line_regex": [
     "^\\s*/btw(?:\\s|$)",
     "(?i)esc to close\\s*$"
    ]
   },
   {
    "id": "transcript_viewer",
    "state": "unknown",
    "priority": 1000,
    "region": "bottom_non_empty_lines(3)",
    "skip_state_update": true,
    "contains": [
     "showing detailed transcript"
    ],
    "any": [
     {
      "contains": [
       "ctrl+o",
       "to toggle"
      ]
     },
     {
      "contains": [
       "ctrl+e",
       "show all"
      ]
     },
     {
      "contains": [
       "ctrl+e",
       "collapse"
      ]
     },
     {
      "contains": [
       "↑↓ scroll"
      ]
     },
     {
      "contains": [
       "? for shortcuts"
      ]
     }
    ]
   },
   {
    "id": "live_blocked_form",
    "state": "blocked",
    "priority": 980,
    "region": "after_last_horizontal_rule",
    "visible_blocker": true,
    "contains": [
     "esc to cancel"
    ],
    "any": [
     {
      "contains": [
       "enter to confirm"
      ]
     },
     {
      "contains": [
       "enter to select"
      ],
      "any": [
       {
        "contains": [
         "tab/arrow keys to navigate"
        ]
       },
       {
        "contains": [
         "arrow keys to navigate"
        ]
       },
       {
        "contains": [
         "arrows to navigate"
        ]
       },
       {
        "contains": [
         "↑/↓ to navigate"
        ]
       },
       {
        "contains": [
         "↑↓ to navigate"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "live_blocked_form_named_session",
    "state": "blocked",
    "priority": 980,
    "region": "whole_recent",
    "visible_blocker": true,
    "regex": [
     "(?i)(?:^|\\n)[ \\t]*enter\\s+to\\s+(?:confirm|select\\s+·\\s+(?:(?:tab/arrow|arrow)\\s+keys|arrows|↑/↓|↑↓)\\s+to\\s+navigate)\\s+·\\s+esc\\s+to\\s+cancel[ \\t]*\\n(?:[ \\t]*\\n)*[ \\t]*─{3,}[^\\n]*(?:\\n(?:[ \\t]*\\n)*[ \\t]+\\d+ tasks? \\(\\d+ done, (?:\\d+ in progress, )?\\d+ open\\)(?:\\n[ \\t]+[◻◼✔][ \\t]+[^\\n]+)+(?:\\n[ \\t]+…[ \\t]+\\+\\d+[ \\t]+pending)?)?(?:\\n[ \\t]*)*\\z"
    ]
   },
   {
    "id": "dynamic_workflow_prompt",
    "state": "blocked",
    "priority": 980,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "run a dynamic workflow?",
     "esc to cancel"
    ]
   },
   {
    "id": "mcp_elicitation_prompt",
    "state": "blocked",
    "priority": 980,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "esc to cancel"
    ],
    "line_regex": [
     "(?i)^\\s*MCP server [\"\\x{201C}].+[\"\\x{201D}] requests your input\\s*$"
    ],
    "all": [
     {
      "any": [
       {
        "line_regex": [
         "^\\s*\\x{276F}?\\s*Accept\\b"
        ]
       },
       {
        "line_regex": [
         "^\\s*\\x{276F}?\\s*Decline\\b"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "live_prompt_box",
    "state": "idle",
    "priority": 950,
    "region": "prompt_box_body",
    "visible_idle": true,
    "line_regex": [
     "^\\s*❯"
    ],
    "not": [
     {
      "contains": [
       "enter to select"
      ]
     },
     {
      "contains": [
       "esc to cancel"
      ]
     },
     {
      "contains": [
       "tab/arrow keys"
      ]
     },
     {
      "contains": [
       "arrow keys to navigate"
      ]
     },
     {
      "contains": [
       "↑/↓ to navigate"
      ]
     }
    ]
   },
   {
    "id": "model_picker_menu",
    "state": "unknown",
    "priority": 900,
    "region": "whole_recent",
    "skip_state_update": true,
    "contains": [
     "select model",
     "enter to set as default",
     "esc to cancel"
    ],
    "not": [
     {
      "contains": [
       "do you want to proceed?"
      ]
     },
     {
      "contains": [
       "enter to select"
      ]
     }
    ]
   },
   {
    "id": "bash_permission_prompt",
    "state": "blocked",
    "priority": 850,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "do you want to proceed?"
    ],
    "any": [
     {
      "contains": [
       "bash command"
      ]
     },
     {
      "contains": [
       "bash("
      ]
     },
     {
      "contains": [
       "contains expansion"
      ]
     },
     {
      "contains": [
       "tab to amend"
      ]
     },
     {
      "contains": [
       "ctrl+e to explain"
      ]
     }
    ],
    "all": [
     {
      "any": [
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*yes\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*1\\.\\s*yes\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*2\\.\\s*yes\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*2\\.\\s*no\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*3\\.\\s*no\\b"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "generic_permission_prompt",
    "state": "blocked",
    "priority": 840,
    "region": "after_last_horizontal_rule",
    "visible_blocker": true,
    "contains": [
     "do you want to proceed?",
     "esc to cancel"
    ],
    "all": [
     {
      "any": [
       {
        "line_regex": [
         "(?i)^\\s*❯?\\s*1\\.\\s*yes\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*2\\.\\s*yes\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*2\\.\\s*no\\b"
        ]
       },
       {
        "line_regex": [
         "(?i)^\\s*3\\.\\s*no\\b"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "legacy_no_prompt_blocker",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "any": [
     {
      "contains": [
       "do you want to"
      ],
      "any": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "contains": [
         "❯"
        ]
       }
      ]
     },
     {
      "contains": [
       "would you like to"
      ],
      "any": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "contains": [
         "❯"
        ]
       }
      ]
     },
     {
      "contains": [
       "waiting for permission"
      ]
     },
     {
      "contains": [
       "do you want to allow this connection?"
      ]
     },
     {
      "contains": [
       "tab to amend"
      ]
     },
     {
      "contains": [
       "ctrl+e to explain"
      ]
     },
     {
      "contains": [
       "do you want to proceed?",
       "esc to cancel"
      ]
     },
     {
      "contains": [
       "review your answers"
      ]
     },
     {
      "contains": [
       "skip interview and plan immediately"
      ]
     }
    ],
    "not": [
     {
      "regex": [
       "(?m)^\\s*❯\\s*$"
      ]
     }
    ]
   },
   {
    "id": "osc_title_idle",
    "state": "idle",
    "priority": 250,
    "region": "osc_title",
    "visible_idle": true,
    "regex": [
     "^\\x{2733} "
    ]
   },
   {
    "id": "osc_progress_idle",
    "state": "idle",
    "priority": 250,
    "region": "osc_progress",
    "regex": [
     "^4;0"
    ]
   }
  ]
 },
 "cline": {
  "id": "cline",
  "version": "2026.09.11.1",
  "aliases": [],
  "rules": [
   {
    "id": "tool_permission",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "let cline use this tool"
      ]
     },
     {
      "contains": [
       "[act mode]",
       "execute command?",
       "yes"
      ]
     },
     {
      "contains": [
       "[act mode]",
       "use this tool?",
       "yes"
      ]
     },
     {
      "contains": [
       "[plan mode]",
       "execute command?",
       "yes"
      ]
     },
     {
      "contains": [
       "[plan mode]",
       "use this tool?",
       "yes"
      ]
     }
    ]
   },
   {
    "id": "inline_tool_permission",
    "state": "blocked",
    "priority": 300,
    "region": "bottom_non_empty_lines(16)",
    "visible_blocker": true,
    "contains": [
     "Cline needs permission",
     "Approve tool call?",
     "[y] Approve",
     "[n] Deny"
    ]
   },
   {
    "id": "inline_question",
    "state": "blocked",
    "priority": 300,
    "region": "bottom_non_empty_lines(24)",
    "visible_blocker": true,
    "line_regex": [
     "^\\s*Cline is asking a question\\s*$",
     "^\\s*>\\s+\\S"
    ],
    "contains": [
     "(Tab)",
     "Shift+Tab"
    ]
   },
   {
    "id": "active_turn",
    "state": "working",
    "priority": 200,
    "region": "bottom_non_empty_lines(20)",
    "visible_working": true,
    "any": [
     {
      "line_regex": [
       "^\\s*[\\x{2801}-\\x{28FF}]\\s+\\S"
      ]
     },
     {
      "contains": [
       "Thinking... (esc to cancel)"
      ]
     }
    ]
   },
   {
    "id": "composer_idle",
    "state": "idle",
    "priority": 100,
    "region": "bottom_non_empty_lines(12)",
    "visible_idle": true,
    "line_regex": [
     "^\\s*❯(?:\\s.*)?$"
    ],
    "contains": [
     "─",
     "(Tab)",
     "Shift+Tab"
    ]
   },
   {
    "id": "default_cline_working",
    "state": "working",
    "priority": -10,
    "region": "whole_recent",
    "visible_working": true,
    "regex": [
     "(?s).+"
    ]
   }
  ]
 },
 "codex": {
  "id": "codex",
  "version": "2026.10.11.1",
  "aliases": [],
  "rules": [
   {
    "id": "osc_title_blocked",
    "state": "blocked",
    "priority": 1100,
    "region": "osc_title",
    "visible_blocker": true,
    "contains": [
     "Action Required"
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1050,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "(?:^| )[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: |$)"
    ]
   },
   {
    "id": "transcript_viewer",
    "state": "unknown",
    "priority": 1000,
    "region": "after_last_prompt_marker",
    "skip_state_update": true,
    "contains": [
     "↑/↓ to scroll",
     "pgup/pgdn to",
     "home/end to jump",
     "q to quit"
    ],
    "any": [
     {
      "contains": [
       "esc to edit prev"
      ]
     },
     {
      "contains": [
       "esc/← to edit prev"
      ]
     }
    ]
   },
   {
    "id": "trust_directory",
    "state": "blocked",
    "priority": 950,
    "region": "top_non_empty_lines(20)",
    "visible_blocker": true,
    "all": [
     {
      "any": [
       {
        "regex": [
         "\\A> You are in [^\\r\\n]+(?:\\r?\\n|$)"
        ]
       },
       {
        "contains": [
         "Folder access"
        ]
       }
      ]
     },
     {
      "any": [
       {
        "regex": [
         "(?s)Do\\s+you\\s+trust\\s+the\\s+contents\\s+of\\s+this\\s+directory\\?"
        ]
       },
       {
        "all": [
         {
          "contains": [
           "Trust this folder?",
           "Codex can read, edit, and run files here"
          ]
         },
         {
          "any": [
           {
            "contains": [
             "Trust and continue"
            ]
           },
           {
            "contains": [
             "enter continue"
            ]
           }
          ]
         }
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "startup_update",
    "state": "blocked",
    "priority": 950,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "any": [
     {
      "all": [
       {
        "contains": [
         "Update available!",
         "Update now"
        ]
       },
       {
        "regex": [
         "Skip\\s+until\\s+next\\s+version",
         "Press enter to continue\\s*\\z"
        ]
       }
      ]
     },
     {
      "all": [
       {
        "regex": [
         "(?m)^\\s*Update\\s+available\\s+·"
        ]
       },
       {
        "regex": [
         "enter\\s+continue\\s+·\\s+esc\\s+skip\\s*\\z"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "live_strong_blocker",
    "state": "blocked",
    "priority": 900,
    "region": "after_last_prompt_marker",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "press enter to confirm or esc to cancel"
      ]
     },
     {
      "contains": [
       "enter to submit answer"
      ]
     },
     {
      "contains": [
       "enter to submit all"
      ]
     },
     {
      "contains": [
       "allow command?"
      ]
     },
     {
      "contains": [
       "All Results",
       "Filesystem Only",
       "Plugins"
      ]
     }
    ]
   },
   {
    "id": "weak_blocker",
    "state": "blocked",
    "priority": 600,
    "region": "whole_recent_without_current_prompt_marker",
    "not": [
     {
      "regex": [
       "(?m)^›[⠁⠂⠄⠈⠐⠠⡀⢀][^\\n]*(?:\\n(?:[^•■✗✓\\n][^\\n]*)?)*\\z"
      ]
     }
    ],
    "any": [
     {
      "contains": [
       "[y/n]"
      ]
     },
     {
      "contains": [
       "yes (y)"
      ]
     },
     {
      "contains": [
       "do you want to"
      ],
      "any": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "contains": [
         "❯"
        ]
       }
      ]
     },
     {
      "contains": [
       "would you like to"
      ],
      "any": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "contains": [
         "❯"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "screen_working_fallback",
    "state": "working",
    "priority": 500,
    "region": "before_current_prompt_marker",
    "visible_working": true,
    "any": [
     {
      "contains": [
       " to interrupt)"
      ]
     },
     {
      "contains": [
       "s)"
      ]
     }
    ],
    "regex": [
     "(?m)^(?:[•◦][ \\t]+)?[^\\s›•◦■✗✓─][^\\r\\n]* \\((?:[0-9]+[hm] )*[0-9]+s(?: • [^\\r\\n]+? to interrupt)?\\)(?: · [^\\r\\n]*)?(?:\\r?\\n(?:[^•◦›■✗✓─\\r\\n][^\\r\\n]*|•[ \\t]+(?:Queued\\s+follow-up\\s+inputs|Messages\\s+to\\s+be\\s+submitted\\s+after\\s+next\\s+tool\\s+call(?:\\s+\\(press\\s+[^\\r\\n]+?\\s+to\\s+interrupt\\s+and\\s+send\\s+immediately\\))?|Messages\\s+to\\s+be\\s+submitted\\s+at\\s+end\\s+of\\s+turn)|›[⠁⠂⠄⠈⠐⠠⡀⢀][^\\r\\n]*)?)*\\s*\\z"
    ],
    "not": [
     {
      "line_regex": [
       "^(?:[•◦][ \\t]+)?Reconnect failed — check the endpoint, then relaunch \\([0-9hms ]+\\)$"
      ]
     }
    ]
   },
   {
    "id": "osc_title_idle",
    "state": "idle",
    "priority": 100,
    "region": "osc_title",
    "visible_idle": true,
    "regex": [
     "\\S"
    ],
    "not": [
     {
      "regex": [
       "(?:^| )[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: |$)"
      ]
     },
     {
      "contains": [
       "Action Required"
      ]
     }
    ]
   }
  ]
 },
 "cursor": {
  "id": "cursor",
  "version": "2026.08.03.1",
  "aliases": [
   "cursor-agent"
  ],
  "rules": [
   {
    "id": "write_file_approval",
    "state": "blocked",
    "priority": 320,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "write to this file?",
     "proceed (y)"
    ],
    "any": [
     {
      "contains": [
       "reject & propose changes"
      ]
     },
     {
      "contains": [
       "esc or n or p"
      ]
     },
     {
      "contains": [
       "add write("
      ]
     }
    ]
   },
   {
    "id": "approval_prompt",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "waiting for approval",
       "run this command?"
      ],
      "any": [
       {
        "contains": [
         "run (once) (y)"
        ]
       },
       {
        "contains": [
         "skip (esc or n)"
        ]
       }
      ]
     },
     {
      "contains": [
       "(y) (enter)"
      ]
     },
     {
      "line_regex": [
       "(?i)^\\s*allow .*\\(y\\)"
      ]
     },
     {
      "contains": [
       "keep (n)"
      ]
     },
     {
      "contains": [
       "skip (esc or n)"
      ]
     },
     {
      "line_regex": [
       "(?i)^\\s*(?:→\\s*)?run .*\\(y\\)"
      ]
     }
    ]
   },
   {
    "id": "stop_hint_working",
    "state": "working",
    "priority": 100,
    "region": "bottom_non_empty_lines(6)",
    "visible_working": true,
    "contains": [
     "ctrl+c to stop"
    ]
   },
   {
    "id": "background_task_status_working",
    "state": "working",
    "priority": 95,
    "region": "bottom_non_empty_lines(5)",
    "visible_working": true,
    "line_regex": [
     "(?i)\\b[1-9][0-9]*\\s+background\\s+tasks?\\b"
    ]
   },
   {
    "id": "spinner_working",
    "state": "working",
    "priority": 90,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "line_regex": [
     "^\\s*(⬡|⬢|[\\u2800-\\u28FF]+)\\s+\\p{Alphabetic}+\\w*ing\\b"
    ]
   }
  ]
 },
 "devin": {
  "id": "devin",
  "version": "2026.06.15.1",
  "aliases": [
   "devin-cli",
   "devin cli"
  ],
  "rules": [
   {
    "id": "workspace_trust_prompt",
    "state": "blocked",
    "priority": 300,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "do you trust the authors of this directory?",
     "with untrusted content.",
     "yes, trust "
    ]
   },
   {
    "id": "permission_prompt",
    "state": "blocked",
    "priority": 290,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "approve once",
     "select",
     "confirm",
     "esc cancel"
    ]
   },
   {
    "id": "running_tools_footer",
    "state": "working",
    "priority": 200,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "contains": [
     "running tools",
     "esc to interrupt"
    ],
    "not": [
     {
      "contains": [
       "approve once",
       "esc cancel"
      ]
     }
    ]
   },
   {
    "id": "guide_while_working",
    "state": "working",
    "priority": 190,
    "region": "bottom_non_empty_lines(6)",
    "visible_working": true,
    "contains": [
     "guide devin while it works"
    ],
    "not": [
     {
      "contains": [
       "approve once",
       "esc cancel"
      ]
     }
    ]
   },
   {
    "id": "tool_reading_timeout",
    "state": "working",
    "priority": 180,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "contains": [
     "reading shell ",
     "timeout:"
    ],
    "not": [
     {
      "contains": [
       "approve once",
       "esc cancel"
      ]
     }
    ]
   },
   {
    "id": "welcome_prompt_footer",
    "state": "idle",
    "priority": 120,
    "region": "bottom_non_empty_lines(8)",
    "visible_idle": true,
    "contains": [
     "ask devin to build",
     "features, fix bugs",
     "your code"
    ],
    "line_regex": [
     "^\\s*❭ Ask Devin to build"
    ],
    "not": [
     {
      "contains": [
       "approve once",
       "esc cancel"
      ]
     },
     {
      "contains": [
       "running tools",
       "esc to interrupt"
      ]
     },
     {
      "contains": [
       "guide devin while it works"
      ]
     }
    ]
   },
   {
    "id": "live_prompt_footer",
    "state": "idle",
    "priority": 100,
    "region": "bottom_non_empty_lines(6)",
    "visible_idle": true,
    "contains": [
     "context:"
    ],
    "line_regex": [
     "^\\s*❭"
    ],
    "not": [
     {
      "contains": [
       "approve once",
       "esc cancel"
      ]
     },
     {
      "contains": [
       "running tools",
       "esc to interrupt"
      ]
     },
     {
      "contains": [
       "guide devin while it works"
      ]
     }
    ]
   }
  ]
 },
 "droid": {
  "id": "droid",
  "version": "2026.06.10.1",
  "aliases": [],
  "rules": [
   {
    "id": "execute_selection_blocker",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "enter to select",
     "esc to cancel"
    ],
    "any": [
     {
      "contains": [
       "↑↓ to navigate"
      ]
     },
     {
      "contains": [
       "use ↑↓ to navigate"
      ]
     }
    ],
    "all": [
     {
      "any": [
       {
        "contains": [
         "> yes, allow"
        ]
       },
       {
        "contains": [
         "> no, cancel"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "selection_menu_blocker",
    "state": "blocked",
    "priority": 290,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "enter select",
     "esc cancel"
    ],
    "any": [
     {
      "contains": [
       "↑/↓ navigate"
      ]
     },
     {
      "contains": [
       "↑↓ navigate"
      ]
     }
    ]
   },
   {
    "id": "spinner_stop_working",
    "state": "working",
    "priority": 110,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "esc to stop"
    ],
    "line_regex": [
     "^\\s*[\\u2800-\\u28FF]"
    ]
   },
   {
    "id": "stop_hint_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "esc to stop"
    ]
   }
  ]
 },
 "gemini": {
  "id": "gemini",
  "version": "2026.06.10.1",
  "aliases": [],
  "rules": [
   {
    "id": "apply_or_allow_change",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "│ Apply this change"
      ]
     },
     {
      "contains": [
       "│ Allow execution"
      ]
     },
     {
      "all": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "any": [
         {
          "contains": [
           "waiting for user confirmation"
          ]
         },
         {
          "contains": [
           "│ Do you want to proceed"
          ]
         },
         {
          "contains": [
           "do you want to proceed?"
          ]
         }
        ]
       }
      ]
     },
     {
      "line_regex": [
       "(?i)^\\s*❯.*(yes|allow)"
      ]
     }
    ]
   },
   {
    "id": "esc_cancel_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "esc to cancel"
    ]
   }
  ]
 },
 "grok": {
  "id": "grok",
  "version": "2026.10.05.1",
  "aliases": [
   "grok-build"
  ],
  "rules": [
   {
    "id": "osc_title_blocked",
    "state": "blocked",
    "priority": 1300,
    "region": "osc_title",
    "visible_blocker": true,
    "contains": [
     "Action Required"
    ]
   },
   {
    "id": "option_dialog_blocked",
    "state": "blocked",
    "priority": 1200,
    "region": "whole_recent",
    "visible_blocker": true,
    "line_regex": [
     "^\\s*┃\\s+[0-9a-z]+\\s+\\([●○]\\)\\s"
    ]
   },
   {
    "id": "permission_hints_blocked",
    "state": "blocked",
    "priority": 1190,
    "region": "bottom_non_empty_lines(2)",
    "visible_blocker": true,
    "contains": [
     ":select",
     "ctrl+o:yolo",
     "ctrl+c:cancel"
    ]
   },
   {
    "id": "question_dialog_hints_blocked",
    "state": "blocked",
    "priority": 1185,
    "region": "bottom_non_empty_lines(2)",
    "visible_blocker": true,
    "contains": [
     "tab:scrollback",
     "shift+x:dismiss"
    ]
   },
   {
    "id": "permission_scope_selector",
    "state": "blocked",
    "priority": 1180,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "yes, proceed",
     "no, reject"
    ],
    "any": [
     {
      "contains": [
       "use ← → to choose permission whitelist scope"
      ]
     },
     {
      "contains": [
       "←/→:scope"
      ]
     }
    ]
   },
   {
    "id": "osc_progress_working",
    "state": "working",
    "priority": 1150,
    "region": "osc_progress",
    "visible_working": true,
    "regex": [
     "^4;1;-1$"
    ]
   },
   {
    "id": "osc_title_idle",
    "state": "idle",
    "priority": 1100,
    "region": "osc_title",
    "visible_idle": true,
    "regex": [
     "(?:^| - )grok$"
    ],
    "not": [
     {
      "regex": [
       "[\\x{2800}-\\x{28FF}]"
      ]
     }
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1000,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "(?:^|\\s)[\\x{2801}-\\x{28FF}](?:\\s|$)"
    ]
   },
   {
    "id": "osc_progress_idle",
    "state": "idle",
    "priority": 950,
    "region": "osc_progress",
    "visible_idle": true,
    "regex": [
     "^4;0;0$"
    ]
   },
   {
    "id": "spinner_status_working",
    "state": "working",
    "priority": 1160,
    "region": "whole_recent",
    "visible_working": true,
    "line_regex": [
     "^\\s*[\\x{2801}-\\x{28FF}]\\s.*\\[stop\\]\\s*$"
    ]
   },
   {
    "id": "esc_cancel_hints_working",
    "state": "working",
    "priority": 1155,
    "region": "bottom_non_empty_lines(2)",
    "visible_working": true,
    "contains": [
     "ctrl+.:shortcuts"
    ],
    "any": [
     {
      "contains": [
       "esc:cancel"
      ]
     },
     {
      "contains": [
       "ctrl+c:cancel"
      ]
     }
    ]
   },
   {
    "id": "waiting_tool_working",
    "state": "working",
    "priority": 1140,
    "region": "whole_recent",
    "visible_working": true,
    "any": [
     {
      "all": [
       {
        "contains": [
         "ctrl+c:cancel",
         "ctrl+enter:interject"
        ]
       },
       {
        "contains": [
         "waiting"
        ]
       }
      ]
     },
     {
      "line_regex": [
       "^\\s*[\\x{2801}-\\x{28FF}]\\s+(Run|Read|Search|List)\\b"
      ]
     }
    ]
   },
   {
    "id": "prompt_hints_idle",
    "state": "idle",
    "priority": 100,
    "region": "bottom_non_empty_lines(2)",
    "visible_idle": true,
    "contains": [
     "ctrl+.:shortcuts"
    ],
    "not": [
     {
      "contains": [
       "esc:cancel"
      ]
     },
     {
      "contains": [
       "ctrl+c:cancel"
      ]
     }
    ]
   }
  ]
 },
 "hermes": {
  "id": "hermes",
  "version": "2026.07.24.1",
  "aliases": [
   "hermes-agent"
  ],
  "rules": [
   {
    "id": "osc_title_blocked",
    "state": "blocked",
    "priority": 1100,
    "region": "osc_title",
    "visible_blocker": true,
    "regex": [
     "^⚠[\\u{fe0e}\\u{fe0f}]?(?:\\s|$)"
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1050,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "^⏳[\\u{fe0e}\\u{fe0f}]?(?:\\s|$)"
    ]
   },
   {
    "id": "dangerous_command_approval",
    "state": "blocked",
    "priority": 900,
    "region": "bottom_non_empty_lines(14)",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "dangerous"
      ]
     },
     {
      "contains": [
       "approval"
      ]
     },
     {
      "contains": [
       "allow once",
       "deny"
      ]
     },
     {
      "line_regex": [
       "(?i)^\\s*[▸>]?\\s*1\\.\\s*allow"
      ]
     }
    ],
    "all": [
     {
      "any": [
       {
        "contains": [
         "enter confirm"
        ]
       },
       {
        "contains": [
         "enter to confirm"
        ]
       },
       {
        "contains": [
         "↑/↓ to select"
        ]
       },
       {
        "contains": [
         "show full command"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "clarification_prompt",
    "state": "blocked",
    "priority": 900,
    "region": "bottom_non_empty_lines(14)",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "hermes needs your"
      ]
     },
     {
      "line_regex": [
       "^\\s*ask\\s+\\S"
      ]
     },
     {
      "contains": [
       "type your answer"
      ]
     }
    ],
    "all": [
     {
      "any": [
       {
        "contains": [
         "enter confirm"
        ]
       },
       {
        "contains": [
         "enter to confirm"
        ]
       },
       {
        "contains": [
         "enter send"
        ]
       },
       {
        "contains": [
         "press enter"
        ]
       },
       {
        "contains": [
         "↑/↓ select"
        ]
       },
       {
        "contains": [
         "↑/↓ to select"
        ]
       },
       {
        "contains": [
         "other (type"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "credential_prompt",
    "state": "blocked",
    "priority": 900,
    "region": "bottom_non_empty_lines(14)",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "sudo password"
      ]
     },
     {
      "contains": [
       "skill setup"
      ]
     },
     {
      "contains": [
       "🔑",
       "for "
      ]
     }
    ]
   },
   {
    "id": "confirmation_prompt",
    "state": "blocked",
    "priority": 900,
    "region": "bottom_non_empty_lines(14)",
    "visible_blocker": true,
    "all": [
     {
      "any": [
       {
        "contains": [
         "approve once",
         "cancel"
        ]
       },
       {
        "contains": [
         "start a new session",
         "keep going"
        ]
       }
      ]
     },
     {
      "any": [
       {
        "contains": [
         "enter to confirm"
        ]
       },
       {
        "contains": [
         "enter confirm"
        ]
       },
       {
        "contains": [
         "type 1/2/3"
        ]
       },
       {
        "contains": [
         "y/n quick"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "interrupt_status_working",
    "state": "working",
    "priority": 950,
    "region": "bottom_non_empty_lines(5)",
    "visible_working": true,
    "any": [
     {
      "contains": [
       "msg=interrupt"
      ]
     },
     {
      "contains": [
       "ctrl+c to interrupt"
      ]
     }
    ]
   },
   {
    "id": "classic_cancel_working",
    "state": "working",
    "priority": 500,
    "region": "bottom_non_empty_lines(5)",
    "visible_working": true,
    "contains": [
     "ctrl+c cancel"
    ]
   },
   {
    "id": "osc_title_idle",
    "state": "idle",
    "priority": 100,
    "region": "osc_title",
    "visible_idle": true,
    "regex": [
     "^✓[\\u{fe0e}\\u{fe0f}]?(?:\\s|$)"
    ]
   }
  ]
 },
 "kilo": {
  "id": "kilo",
  "version": "2026.06.10.1",
  "aliases": [
   "kilo-code",
   "kilo code",
   "herdr:kilo"
  ],
  "rules": [
   {
    "id": "opencode_permission",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "△ Permission required"
      ]
     },
     {
      "contains": [
       "esc dismiss"
      ],
      "any": [
       {
        "contains": [
         "enter confirm"
        ]
       },
       {
        "contains": [
         "enter submit"
        ]
       },
       {
        "contains": [
         "enter toggle"
        ]
       }
      ],
      "all": [
       {
        "any": [
         {
          "contains": [
           "↑↓ select"
          ]
         },
         {
          "contains": [
           "⇆ tab"
          ]
         }
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "esc_interrupt_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "esc interrupt"
    ]
   }
  ]
 },
 "kimi": {
  "id": "kimi",
  "version": "2026.06.10.1",
  "aliases": [
   "kimi-code",
   "kimi code"
  ],
  "rules": [
   {
    "id": "current_approval_panel",
    "state": "blocked",
    "priority": 400,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "↵ confirm"
    ],
    "any": [
     {
      "contains": [
       "run this command?"
      ]
     },
     {
      "contains": [
       "write this file?"
      ]
     },
     {
      "contains": [
       "apply these edits?"
      ]
     },
     {
      "contains": [
       "stop this task?"
      ]
     },
     {
      "contains": [
       "ready to build with this plan?"
      ]
     },
     {
      "line_regex": [
       "(?i)^\\s*▶?\\s*approve .*\\?$"
      ]
     }
    ],
    "all": [
     {
      "contains": [
       " choose"
      ]
     },
     {
      "any": [
       {
        "contains": [
         "approve"
        ]
       },
       {
        "contains": [
         "reject"
        ]
       },
       {
        "contains": [
         "revise"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "question_panel",
    "state": "blocked",
    "priority": 390,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "↑↓ select",
     "esc cancel"
    ],
    "line_regex": [
     "^\\s*question\\s*$",
     "^\\s*\\? "
    ],
    "any": [
     {
      "contains": [
       "↵ choose"
      ]
     },
     {
      "contains": [
       "↵ toggle"
      ]
     },
     {
      "contains": [
       "↵ save"
      ]
     }
    ]
   },
   {
    "id": "legacy_approval_panel",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "contains": [
     "requesting approval",
     "reject"
    ],
    "any": [
     {
      "contains": [
       "approve once"
      ]
     },
     {
      "contains": [
       "approve for this session"
      ]
     }
    ],
    "all": [
     {
      "any": [
       {
        "contains": [
         "1/2/3/4 choose"
        ]
       },
       {
        "contains": [
         "↵ confirm"
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "background_agent_status_working",
    "state": "working",
    "priority": 120,
    "region": "bottom_non_empty_lines(3)",
    "visible_working": true,
    "line_regex": [
     "(?i)\\bkimi[-\\w.]*\\s+thinking\\b.*\\[[1-9][0-9]*\\s+agents?\\s+running\\]"
    ]
   },
   {
    "id": "moon_spinner_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "line_regex": [
     "^\\s*(🌕|🌖|🌗|🌘|🌑|🌒|🌓|🌔)\\s*$"
    ]
   },
   {
    "id": "braille_spinner_working",
    "state": "working",
    "priority": 90,
    "region": "whole_recent",
    "visible_working": true,
    "line_regex": [
     "(?i)^\\s*[\\u2800-\\u28FF]+\\s*(thinking\\.\\.\\.|working\\.\\.\\.|using )"
    ]
   }
  ]
 },
 "kiro": {
  "id": "kiro",
  "version": "2026.09.19.1",
  "aliases": [
   "kiro-cli"
  ],
  "rules": [
   {
    "id": "live_prompt_idle",
    "state": "idle",
    "priority": 1100,
    "region": "bottom_non_empty_lines(4)",
    "visible_idle": true,
    "line_regex": [
     "(?i)^\\s*[>›]\\s*ask a question or describe a task(?:\\s+(?:enter|↵))?\\s*$"
    ]
   },
   {
    "id": "tool_approval",
    "state": "blocked",
    "priority": 1050,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "any": [
     {
      "all": [
       {
        "regex": [
         "(?is)(?:^|\\n)\\s*esc\\s+to\\s+close\\b(?:[^\\n]*\\bto\\s+navigate\\b[^\\n]*|.*\\bto\\s+navigate\\b.*\\bto\\s+select\\b.*\\btab\\s+to\\s+edit|[^\\n]*\\benter\\s+to\\s+see\\s+more\\s+options)\\s*\\z"
        ]
       },
       {
        "any": [
         {
          "line_regex": [
           "(?i)^\\s*[>❯]\\s*(?:allow|always allow|deny|always deny)\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?allow\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?always allow\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?deny\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?always deny\\s*$"
          ]
         },
         {
          "line_regex": [
           "(?i)^\\s*[>❯]\\s*(?:yes, single permission|trust, always allow in this session|no \\(tab to edit\\))\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?yes, single permission\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?trust, always allow in this session\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?no \\(tab to edit\\)\\s*$"
          ]
         },
         {
          "line_regex": [
           "(?i)^\\s*[>❯]\\s*(?:trust\\b.*|entire tool)\\s*$",
           "(?i)^\\s*(?:[>❯]\\s*)?(?:trust )?entire tool(?:\\s+\\([^\\n]*\\))?(?:\\s+(?:session|workspace|always))?\\s*$"
          ]
         }
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "tool_approval_edit",
    "state": "blocked",
    "priority": 1045,
    "region": "whole_recent",
    "visible_blocker": true,
    "regex": [
     "(?im)(?:^|\\n)[ \\t]*[-─]+[ \\t]*\\n[^\\n]*requires\\s+approval\\s*[·.]\\s*modify\\s+request[ \\t]*\\n(?:[ \\t]*\\n|[^\\n]*[^\\s─-][^\\n]*\\n)*?[ \\t]*[>›][ \\t]*[^\\n]*\\n(?:[ \\t]*\\n|[^\\n]*[^\\s─-][^\\n]*\\n)*[ \\t]*[-─]+[ \\t]*\\n[ \\t]*esc[ \\t]+to[ \\t]+close[ \\t]*\\n?\\z"
    ]
   },
   {
    "id": "crew_approval",
    "state": "blocked",
    "priority": 1040,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "tool approval",
     "approve all pending",
     "configure individually (agent monitor)",
     "exit (cancel subagents)"
    ]
   },
   {
    "id": "question_panel",
    "state": "blocked",
    "priority": 1030,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "contains": [
     "to navigate",
     "to submit",
     "esc to cancel"
    ]
   },
   {
    "id": "live_working_footer",
    "state": "working",
    "priority": 950,
    "region": "bottom_non_empty_lines(4)",
    "visible_working": true,
    "contains": [
     "kiro is working",
     "type to steer",
     "ctrl+s to queue"
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 900,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "(?i)^[◐◓◑◒/|\\\\-]\\s+kiro:"
    ]
   },
   {
    "id": "osc_progress_working",
    "state": "working",
    "priority": 890,
    "region": "osc_progress",
    "visible_working": true,
    "regex": [
     "^4;3;?$"
    ]
   }
  ]
 },
 "letta": {
  "id": "letta",
  "version": "2026.08.24.1",
  "aliases": [
   "letta-code",
   "letta code"
  ],
  "rules": [
   {
    "id": "osc_progress_blocked",
    "state": "blocked",
    "priority": 1400,
    "region": "osc_progress",
    "visible_blocker": true,
    "regex": [
     "^4;3(?:;|$)"
    ]
   },
   {
    "id": "osc_title_blocked",
    "state": "blocked",
    "priority": 1300,
    "region": "osc_title",
    "visible_blocker": true,
    "regex": [
     "^\\[ [!.] \\] Action Required(?: \\| |$)"
    ]
   },
   {
    "id": "command_approval",
    "state": "blocked",
    "priority": 1200,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "contains": [
     "Run this command?",
     "Enter to select · Esc to cancel"
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 900,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "(?:^| )[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: |$)"
    ]
   },
   {
    "id": "active_status",
    "state": "working",
    "priority": 850,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "line_regex": [
     "^\\s*(?:\\S+\\s+)+is(?: \\S+)*… \\((?:esc to interrupt(?: · .*)?|interrupting)\\)\\s*$"
    ]
   },
   {
    "id": "running_tool",
    "state": "working",
    "priority": 800,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "line_regex": [
     "^\\s*(?:└\\s*)?Running\\.\\.\\.\\s*(?:\\(.*\\))?$"
    ]
   },
   {
    "id": "profile_selector",
    "state": "unknown",
    "priority": 700,
    "region": "bottom_non_empty_lines(12)",
    "contains": [
     "Create a new agent (--new)",
     "Enter select · Esc exit"
    ]
   },
   {
    "id": "composer_input",
    "state": "unknown",
    "priority": 150,
    "region": "bottom_non_empty_lines(8)",
    "line_regex": [
     "^\\s*›\\s+\\S.*$"
    ],
    "not": [
     {
      "line_regex": [
       "^\\s*›\\s+Try\\s+\""
      ]
     }
    ]
   },
   {
    "id": "composer_idle",
    "state": "idle",
    "priority": 100,
    "region": "bottom_non_empty_lines(8)",
    "visible_idle": true,
    "any": [
     {
      "line_regex": [
       "^\\s*›\\s*$"
      ]
     },
     {
      "line_regex": [
       "^\\s*›\\s+Try\\s+\""
      ]
     }
    ],
    "not": [
     {
      "line_regex": [
       "^\\s*(?:\\S+\\s+)+is(?: \\S+)*… \\((?:esc to interrupt(?: · .*)?|interrupting)\\)\\s*$"
      ]
     },
     {
      "line_regex": [
       "^\\s*(?:└\\s*)?Running\\.\\.\\.\\s*(?:\\(.*\\))?$"
      ]
     }
    ]
   },
   {
    "id": "no_live_state_evidence",
    "state": "unknown",
    "priority": 0,
    "region": "whole_recent",
    "regex": [
     "(?s)^.*$"
    ]
   }
  ]
 },
 "maki": {
  "id": "maki",
  "version": "2026.07.09.2",
  "aliases": [],
  "rules": [
   {
    "id": "permission_prompt",
    "state": "blocked",
    "priority": 980,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "permission required"
    ],
    "any": [
     {
      "contains": [
       "y allow",
       "n deny"
      ]
     },
     {
      "contains": [
       "confirm allow"
      ]
     },
     {
      "contains": [
       "confirm deny"
      ]
     },
     {
      "contains": [
       "enter deny",
       "esc cancel"
      ]
     }
    ]
   },
   {
    "id": "plan_complete_form",
    "state": "blocked",
    "priority": 970,
    "region": "whole_recent",
    "visible_blocker": true,
    "contains": [
     "plan complete",
     "enter confirm"
    ],
    "any": [
     {
      "contains": [
       "space toggle parallel"
      ]
     },
     {
      "contains": [
       "edit plan"
      ]
     }
    ]
   },
   {
    "id": "status_bar_spinner_working",
    "state": "working",
    "priority": 900,
    "region": "bottom_non_empty_lines(1)",
    "visible_working": true,
    "line_regex": [
     "^( [\\x{2800}-\\x{28FF}]){1,2} \\[(BUILD|PLAN|BASH)\\]"
    ]
   },
   {
    "id": "status_bar_idle",
    "state": "idle",
    "priority": 850,
    "region": "bottom_non_empty_lines(1)",
    "visible_idle": true,
    "line_regex": [
     "^ \\[(BUILD|PLAN|BASH)\\]"
    ]
   },
   {
    "id": "prompt_box_idle",
    "state": "idle",
    "priority": 840,
    "region": "bottom_non_empty_lines(3)",
    "visible_idle": true,
    "line_regex": [
     "^❯ "
    ],
    "not": [
     {
      "contains": [
       "queue another prompt"
      ]
     },
     {
      "line_regex": [
       "^( [\\x{2800}-\\x{28FF}]){1,2} "
      ]
     }
    ]
   }
  ]
 },
 "muse": {
  "id": "muse",
  "version": "2026.08.26.1",
  "aliases": [
   "muse-code",
   "muse-cli"
  ],
  "rules": [
   {
    "id": "workspace_trust_blocked",
    "state": "blocked",
    "priority": 970,
    "region": "bottom_non_empty_lines(12)",
    "visible_blocker": true,
    "contains": [
     "Do you trust this workspace?"
    ],
    "any": [
     {
      "contains": [
       "Trust and continue"
      ]
     },
     {
      "contains": [
       "Use Up/Down"
      ]
     }
    ]
   },
   {
    "id": "pick_request_blocked",
    "state": "blocked",
    "priority": 950,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "Enter to select",
       "Tab for an optional note"
      ]
     },
     {
      "contains": [
       "Enter to toggle",
       "Esc to interrupt"
      ]
     }
    ]
   },
   {
    "id": "menu_overlay",
    "state": "unknown",
    "priority": 940,
    "region": "bottom_non_empty_lines(8)",
    "skip_state_update": true,
    "any": [
     {
      "contains": [
       "enter confirm",
       "esc go back"
      ]
     },
     {
      "contains": [
       "enter save",
       "esc go back"
      ]
     },
     {
      "contains": [
       "space toggle",
       "esc close",
       "type filter"
      ]
     }
    ]
   },
   {
    "id": "working_esc_interrupt",
    "state": "working",
    "priority": 900,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "contains": [
     "esc to interrupt"
    ],
    "not": [
     {
      "contains": [
       "Enter to select",
       "Tab for an optional note"
      ]
     },
     {
      "contains": [
       "Enter to toggle",
       "Esc to interrupt"
      ]
     }
    ]
   },
   {
    "id": "blocked_approval",
    "state": "blocked",
    "priority": 850,
    "region": "bottom_non_empty_lines(8)",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "Allow this stage once",
       "Always allow in this workspace"
      ]
     },
     {
      "contains": [
       "Allow once",
       "Allow for this session"
      ]
     },
     {
      "contains": [
       "Yes, proceed",
       "Yes, don't ask again this session"
      ]
     }
    ]
   },
   {
    "id": "idle_prompt",
    "state": "idle",
    "priority": 700,
    "region": "bottom_non_empty_lines(5)",
    "visible_idle": true,
    "any": [
     {
      "line_regex": [
       "^\\s*⟩\\s*$"
      ]
     },
     {
      "line_regex": [
       "^\\s*⟩\\s+\\S"
      ]
     }
    ],
    "not": [
     {
      "contains": [
       "esc to interrupt"
      ]
     },
     {
      "contains": [
       "Enter to select",
       "Tab for an optional note"
      ]
     },
     {
      "contains": [
       "Enter to toggle",
       "Esc to interrupt"
      ]
     },
     {
      "contains": [
       "enter confirm",
       "esc go back"
      ]
     },
     {
      "contains": [
       "enter save",
       "esc go back"
      ]
     },
     {
      "contains": [
       "space toggle",
       "esc close",
       "type filter"
      ]
     }
    ]
   },
   {
    "id": "idle_status_fallback",
    "state": "idle",
    "priority": 500,
    "region": "bottom_non_empty_lines(3)",
    "visible_idle": true,
    "line_regex": [
     "^\\s*\\S+ · (none|minimal|low|medium|high|xhigh|ultra) · "
    ],
    "not": [
     {
      "contains": [
       "esc to interrupt"
      ]
     }
    ]
   }
  ]
 },
 "opencode": {
  "id": "opencode",
  "version": "2026.06.10.1",
  "aliases": [
   "open-code",
   "herdr:opencode"
  ],
  "rules": [
   {
    "id": "permission_required",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "△ Permission required"
      ]
     },
     {
      "contains": [
       "esc dismiss"
      ],
      "any": [
       {
        "contains": [
         "enter confirm"
        ]
       },
       {
        "contains": [
         "enter submit"
        ]
       },
       {
        "contains": [
         "enter toggle"
        ]
       }
      ],
      "all": [
       {
        "any": [
         {
          "contains": [
           "↑↓ select"
          ]
         },
         {
          "contains": [
           "⇆ tab"
          ]
         }
        ]
       }
      ]
     }
    ]
   },
   {
    "id": "interrupt_hint_working",
    "state": "working",
    "priority": 110,
    "region": "whole_recent",
    "visible_working": true,
    "any": [
     {
      "contains": [
       "esc to interrupt"
      ]
     },
     {
      "contains": [
       "ctrl+c to interrupt"
      ]
     },
     {
      "contains": [
       "press esc to interrupt"
      ]
     },
     {
      "line_regex": [
       "(?i).*opencode.*esc (again to )?interrupt"
      ]
     }
    ]
   },
   {
    "id": "progress_bar_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "regex": [
     "(■|⬝){4,}"
    ]
   }
  ]
 },
 "pi": {
  "id": "pi",
  "version": "2026.10.01.1",
  "aliases": [
   "herdr:pi"
  ],
  "rules": [
   {
    "id": "working_literal",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "any": [
     {
      "contains": [
       "Working..."
      ]
     },
     {
      "line_regex": [
       "^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working$"
      ]
     }
    ]
   },
   {
    "id": "working_border",
    "state": "working",
    "priority": 100,
    "region": "bottom_non_empty_lines(12)",
    "visible_working": true,
    "any": [
     {
      "line_regex": [
       "^── [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working ─+$"
      ]
     },
     {
      "line_regex": [
       "^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working$"
      ]
     }
    ]
   }
  ]
 },
 "qodercli": {
  "id": "qodercli",
  "version": "2026.06.10.1",
  "aliases": [
   "qoderclicn",
   "qoder",
   "qodercn"
  ],
  "rules": [
   {
    "id": "confirmation_or_input_blocker",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "contains": [
       "waiting for user confirmation"
      ],
      "any": [
       {
        "contains": [
         "yes"
        ]
       },
       {
        "contains": [
         "no"
        ]
       },
       {
        "contains": [
         "allow"
        ]
       },
       {
        "contains": [
         "reject"
        ]
       }
      ]
     },
     {
      "contains": [
       "awaiting approval"
      ],
      "any": [
       {
        "contains": [
         "allow"
        ]
       },
       {
        "contains": [
         "reject"
        ]
       }
      ]
     },
     {
      "contains": [
       "permission required"
      ]
     },
     {
      "contains": [
       "allow once or always?"
      ]
     },
     {
      "contains": [
       "asking user"
      ]
     },
     {
      "contains": [
       "enter your response"
      ]
     },
     {
      "contains": [
       "review your answers:"
      ]
     },
     {
      "contains": [
       "shell awaiting input"
      ]
     }
    ]
   },
   {
    "id": "cancel_hint_working",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "contains": [
     "(esc to cancel,"
    ]
   },
   {
    "id": "spinner_working",
    "state": "working",
    "priority": 90,
    "region": "whole_recent",
    "visible_working": true,
    "line_regex": [
     "^\\s*[\\u2800-\\u28FF]\\s+.*\\p{Alphabetic}"
    ]
   }
  ]
 },
 "qwen": {
  "id": "qwen",
  "version": "2026.08.14.1",
  "aliases": [
   "qwen-code",
   "qwen code"
  ],
  "rules": [
   {
    "id": "osc_title_blocked",
    "state": "blocked",
    "priority": 1200,
    "region": "osc_title",
    "visible_blocker": true,
    "regex": [
     "^\\x{2733}\\x{FE0E}? "
    ]
   },
   {
    "id": "osc_title_working",
    "state": "working",
    "priority": 1100,
    "region": "osc_title",
    "visible_working": true,
    "regex": [
     "^\\x{25D0}\\x{FE0E}? "
    ]
   },
   {
    "id": "waiting_for_confirmation",
    "state": "blocked",
    "priority": 1000,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "line_regex": [
     "^\\s*⠏\\s+.*\\.\\.\\.\\s*$"
    ],
    "any": [
     {
      "contains": [
       "Waiting for user confirmation..."
      ]
     },
     {
      "contains": [
       "等待用户确认..."
      ]
     },
     {
      "contains": [
       "等待用戶確認..."
      ]
     },
     {
      "contains": [
       "Warten auf Benutzerbestätigung..."
      ]
     },
     {
      "contains": [
       "En attente de la confirmation de l'utilisateur..."
      ]
     },
     {
      "contains": [
       "ユーザーの確認を待っています..."
      ]
     },
     {
      "contains": [
       "Aguardando confirmação do usuário..."
      ]
     },
     {
      "contains": [
       "Ожидание подтверждения от пользователя..."
      ]
     },
     {
      "contains": [
       "Esperant la confirmació de l'usuari..."
      ]
     }
    ]
   },
   {
    "id": "tool_confirmation",
    "state": "blocked",
    "priority": 990,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "contains": [
     "yes, allow once"
    ],
    "any": [
     {
      "contains": [
       "apply this change?"
      ]
     },
     {
      "contains": [
       "allow execution of:"
      ]
     },
     {
      "contains": [
       "allow execution of mcp tool"
      ]
     },
     {
      "contains": [
       "do you want to proceed?"
      ]
     },
     {
      "contains": [
       "shell command execution"
      ]
     }
    ]
   },
   {
    "id": "question_dialog",
    "state": "blocked",
    "priority": 980,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "line_regex": [
     "^\\s*[❯›]\\s*(?:\\[(?: |✓)\\]\\s*)?\\d+\\.\\s+",
     "^\\s*↑/↓\\s*:.*(?:Enter|Return)\\s*:"
    ]
   },
   {
    "id": "folder_trust_dialog",
    "state": "blocked",
    "priority": 970,
    "region": "bottom_non_empty_lines(20)",
    "visible_blocker": true,
    "contains": [
     "do you trust this folder?",
     "trust folder (",
     "don't trust (esc)"
    ]
   },
   {
    "id": "cancel_hint_working",
    "state": "working",
    "priority": 900,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "line_regex": [
     "^\\s*(?:[⠁-⣿]|\\.{1,2})\\s+.*\\(\\d+(?:m(?:\\s+\\d+s)?|s).*\\s·\\sesc to cancel\\)\\s*$"
    ]
   },
   {
    "id": "narrow_cancel_hint_working",
    "state": "working",
    "priority": 890,
    "region": "bottom_non_empty_lines(8)",
    "visible_working": true,
    "line_regex": [
     "^\\s*\\(\\d+(?:m(?:\\s+\\d+s)?|s)\\s·\\sesc to cancel\\)\\s*$"
    ]
   },
   {
    "id": "osc_tool_progress_working",
    "state": "working",
    "priority": 850,
    "region": "osc_progress",
    "visible_working": true,
    "regex": [
     "^4;3(?:;|$)"
    ]
   },
   {
    "id": "composer_idle",
    "state": "idle",
    "priority": 100,
    "region": "bottom_non_empty_lines(30)",
    "visible_idle": true,
    "line_regex": [
     "^\\s*>\\s*(?:type\\s*)?.*$"
    ],
    "any": [
     {
      "contains": [
       "type your message"
      ]
     },
     {
      "contains": [
       "your message or @path/to/file"
      ]
     },
     {
      "contains": [
       "@path/to/file"
      ]
     },
     {
      "contains": [
       "type",
       "mes",
       "sage",
       "@pat",
       "h/to",
       "/fil"
      ]
     }
    ]
   }
  ]
 },
 "copilot": {
  "id": "copilot",
  "version": "2026.12.05.2",
  "aliases": [
   "github-copilot",
   "ghcs"
  ],
  "rules": [
   {
    "id": "selection_blocker",
    "state": "blocked",
    "priority": 300,
    "region": "whole_recent",
    "visible_blocker": true,
    "any": [
     {
      "regex": [
       "(?imx)^[\\x20\\t│║|]*(?:[^│║|·•,\\r\\n]+[·•,|][\\x20\\t]*)*\n \\be\\r?\\n?n\\r?\\n?t\\r?\\n?e\\r?\\n?r (?:[\\x20\\t]+|[\\x20\\t]*\\r?\\n[\\x20\\t]*)(?:(?:to[\\x20\\t]+)?s\\r?\\n?e\\r?\\n?l\\r?\\n?e\\r?\\n?c\\r?\\n?t|to[\\x20\\t]+(?:confirm|submit)|accept)\\b\n [\\x20\\t]*(?:[·•,|][^│║|·•,\\r\\n]+)*[\\x20\\t]*\n (?:[·•,|][\\x20\\t]*|[\\x20\\t]+|[\\x20\\t│║|·•,]*\\r?\\n[\\x20\\t│║|·•,]*(?:[^│║|·•,\\r\\n]+[·•,|][\\x20\\t]*)*)\n \\be\\r?\\n?s\\r?\\n?c (?:[\\x20\\t]+|[\\x20\\t]*\\r?\\n[\\x20\\t]*)(?:to[\\x20\\t]+)?c\\r?\\n?a\\r?\\n?n\\r?\\n?c\\r?\\n?e\\r?\\n?l\\b\n [\\x20\\t]*(?:[·•,│║|]|$)\n  "
      ]
     },
     {
      "regex": [
       "(?imx)^[\\x20\\t│║|]*(?:[^│║|·•,\\r\\n]+[·•,|][\\x20\\t]*)*\n \\be\\r?\\n?s\\r?\\n?c (?:[\\x20\\t]+|[\\x20\\t]*\\r?\\n[\\x20\\t]*)(?:to[\\x20\\t]+)?c\\r?\\n?a\\r?\\n?n\\r?\\n?c\\r?\\n?e\\r?\\n?l\\b\n [\\x20\\t]*(?:[·•,|][^│║|·•,\\r\\n]+)*[\\x20\\t]*\n (?:[·•,|][\\x20\\t]*|[\\x20\\t]+|[\\x20\\t│║|·•,]*\\r?\\n[\\x20\\t│║|·•,]*(?:[^│║|·•,\\r\\n]+[·•,|][\\x20\\t]*)*)\n \\be\\r?\\n?n\\r?\\n?t\\r?\\n?e\\r?\\n?r (?:[\\x20\\t]+|[\\x20\\t]*\\r?\\n[\\x20\\t]*)(?:(?:to[\\x20\\t]+)?s\\r?\\n?e\\r?\\n?l\\r?\\n?e\\r?\\n?c\\r?\\n?t|to[\\x20\\t]+(?:confirm|submit)|accept)\\b\n [\\x20\\t]*(?:[·•,│║|]|$)\n  "
      ]
     }
    ]
   },
   {
    "id": "background_agents_working",
    "state": "working",
    "priority": 110,
    "region": "bottom_non_empty_lines(14)",
    "visible_working": true,
    "line_regex": [
     "(?i)^\\s*(?:[a-z][a-z0-9 -]{0,20}\\s*·\\s*)*[◎◉●○\\u2801-\\u28ff]\\s+Waiting for background agents(?:\\s|·|$)"
    ]
   },
   {
    "id": "working_cancel_hint",
    "state": "working",
    "priority": 100,
    "region": "whole_recent",
    "visible_working": true,
    "any": [
     {
      "contains": [
       "esc to cancel"
      ]
     },
     {
      "contains": [
       "esc cancel"
      ]
     },
     {
      "contains": [
       "esc again to cancel"
      ]
     },
     {
      "contains": [
       "esc interrupt"
      ]
     }
    ]
   },
   {
    "id": "working_interrupt_footer",
    "state": "working",
    "priority": 105,
    "region": "bottom_non_empty_lines(14)",
    "visible_working": true,
    "regex": [
     "(?im)^[ \\t]*(?:[a-z][a-z0-9 -]{0,20}[ \\t]*·[ \\t]*)*[◎◉●○\\u2801-\\u28ff][ \\t]+\\S[^\\r\\n]*?(?:[ \\t(]+|\\r?\\n[ \\t]*(?:·[ \\t]*)?(?:\\d+(?:\\.\\d+)? [KMG]?i?B[ \\t]+)?\\(?)(?:ctrl\\+c|esc esc)[ \\t]+interrupt\\b"
    ]
   }
  ]
 }
};
