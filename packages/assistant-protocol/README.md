# @mongodb-js/assistant-protocol

The protocol between the MongoDB Assistant server and its clients:
what both sides must agree on. It is internal to this repository;
product teams use `@mongodb-js/assistant-sdk`, which re-exports the types
they need.

It contains:

- Zod schemas for `POST /responses` bodies, input items and tools
- Stream event and output item parsers
- Annotation classification and builders for references, skills,
  verified answers, promotions and suggested prompts
- The default entrypoint
- The feedback body, error body parsing, headers, paths and model names
- The surfaces the backend recognizes, and the request origins they map to

`mongodb-chatbot-server` doesn't import these schemas yet. Moving it onto
them makes drift between the server and the SDK fail at compile time.
