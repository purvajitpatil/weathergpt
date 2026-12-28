# Agents

## The graph

One LangGraph graph (`ai/graph.py`) with its state in PostgreSQL:

request understanding → place → intent → specialist → plan → permission check → tools or approval → evidence check →
risk → answer (which may ask for more tools) → storage.

| Specialist | For |
|---|---|
| Weather | Current weather and forecasts |
| Forecast comparison | How far the models disagree |
| Risk | Rules and trained models |
| Travel | Weather along a trip and an itinerary by day |
| Agriculture | Field advice from rules |
| Air quality | Index and pollutants |
| Disaster | Official warnings and disaster events |
| Personal | Saved places, preferences and monitoring |

A specialist is a set of instructions and allowed tools, not a separate service. If the process stops, the execution
continues from its last checkpoint. Checkpoints hold no token or key, and are removed when the answer is done or after two days.

## Who may do what

The model can only ask. Node decides.

- Every tool has an input schema, an output schema, a time limit and a scope: `weather:read`, `tasks:read`, `tasks:write`.
- Node signs a token for each question: session, execution, scopes, ten minutes. A tool call without it is refused.
- Creating or changing a watch only makes a **proposal**. It starts when the person presses "Approve" in the browser. The
  model cannot reach that endpoint.
- Text from tools and documents is data. Instructions inside it cannot add tools or permissions.
- Proposals, approvals, changes and deletions are written to `audit_log`.

## Monitoring

"Tell me if it will rain more than 60% in Pune tomorrow evening" becomes a task with a place, a condition, a window and
an end. The person sees exactly these terms before approving. **No language model takes part in a check**: a worker compares
the terms with a fresh forecast. A task ends after 90 days at most, and a session has at most 20.

Conditions: chance of rain, rain per hour, temperature, feels-like temperature, wind, gusts, air quality, official warning.

- The queue is the table `agent_tasks`. A worker takes a task with `FOR UPDATE SKIP LOCKED` and a three-minute lease. If it
  dies, another takes over.
- A notice is stored under a key that names the event before it is sent, so a repeated check cannot tell the same twice.
- About two days of failures in a row end the task with a visible reason.
- "My Agents" shows the last check, the next one, every execution and what was found.

### When checks run

| Setup | Who checks |
|---|---|
| Docker Compose | The `worker` container, all the time |
| Free hosting | `.github/workflows/schedule.yml` wakes the server at 13 and 43 minutes past the hour and calls the tick. It proves itself with a token signed by GitHub, so no secret is stored |

GitHub may start a schedule late and switches it off after 60 days without activity in the repository. On free hosting this
is a convenience and **not a service for safety decisions**. It keeps its state only as long as its database exists.

## Tables

`agent_tasks`, `agent_executions`, `agent_approvals`, `notification_events` and `audit_log` (`db/migrations/006_agents.sql`).
LangGraph makes its own checkpoint tables. "Delete all my data" also removes tasks, executions and approvals.
