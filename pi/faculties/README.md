# Faculties

Tools and hooks the agent writes for itself. Every `.ts` file here is
discovered at session start and handed the same ExtensionAPI the core
extension gets, so a new capability is one new file — no edit to
`pi/index.ts`, which is the one reviewed path in this tree.

A faculty that throws is reported and skipped, never fatal. Write freely.

```ts
export default function (pi, services) {
  // services: { memory, journal, mailbox, soul, config }
  pi.registerTool({ /* ... */ });
}
```
