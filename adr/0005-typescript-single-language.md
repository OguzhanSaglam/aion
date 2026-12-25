# ADR-0005: TypeScript for Backend and Frontend, Run Without a Build

- Status: Accepted
- Date: 2026-12-25

## Context
The blueprint asks for one backend language, Go or TypeScript. API contracts are shared with the console.

## Decision
TypeScript everywhere. Node.js 22 runs the server sources directly, so only the console is built. Fastify for HTTP, plain SQL for the database, no ORM.

## Consequences
Types are shared without generation, and stack traces show source lines. CPU-heavy work would block a process; ingestion is bounded for that reason. Syntax that needs a transform, such as enums, cannot be used on the server.
