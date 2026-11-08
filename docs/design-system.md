# AgentOS: the supervisor’s workspace

AgentOS is a place to delegate real work and retain oversight. Its identity is an open workspace with Alex at its center, not a dashboard of metrics.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| Graphite | #141419 | Navigation and outer shell |
| Canvas | #19191f | Main workspace |
| Raised | #222229 | Composer and interactive surfaces |
| Soft white | #eeeef2 | Primary text |
| Quiet | #a5a3b1 | Supporting text |
| Iris | #ad9af3 | Alex, active selection, primary actions |

Borders use translucent soft white. Success and warning colors convey state, never decoration. Geist Sans is the single family: 36px conversational headline, 28px page title, 16px body, 13px controls, 12px supporting text. Headings use medium weight and modest negative tracking. Content is left aligned, except Alex’s opening invitation.

## Layout

An open conversation makes delegation the primary action. A narrow navigation column keeps the team and work one click away. Operational screens use rows and timelines, reserving contained surfaces for editing and approval boundaries.

```
[AgentOS       ] [Workspace / Alex                         ]
[Workspace     ] [Alex / AI supervisor          Apps       ]
[Alex         ] [                                         ]
[AI Team      ] [          Alex’s signature                ]
[Jobs & activity] [        What’s the goal?                 ]
[Connected apps] [         suggested starting points        ]
[Settings     ] [                                         ]
[             ] [     Goal composer                       ]
[Profile      ] [     Oversight guidance                   ]
```

Alternative considered: overview metrics with employee cards. Rejected because it makes supervision look like generic administration and distracts from delegation. The signature element is Alex’s iris monogram with an orbital frame; surrounding screens stay quiet.

## Interaction

Suggestions fill the composer and leave submission to the user. Employee profiles reveal real instructions and retain existing edit and chat actions. Job approval boundaries remain explicit, including recipients, tools, limits, and expiry. Existing permission checks and APIs remain authoritative. Avoid fabricated activity, statistics, and availability claims.

Use 4px spacing increments, 8px control radii, 12px editing surfaces, and circular employee identities. Motion answers an action; only one entrance per view. Always show keyboard focus, respect reduced motion, and reflow navigation on mobile. Empty states give a concrete next action.
