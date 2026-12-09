-- Spec 2795 R-S8 (quality bar 9): Matrix stores only messages sent to it.
-- Executable counterpart: the fast-check property in tests/gateway/slack-company-service.test.ts
-- ("never persists fetched thread text on any ingest path").
module slackStorage

abstract sig Content {}
-- Sent to Matrix, or written by Matrix.
sig Mention, DirectMessage, MatrixReply extends Content {}
one sig ContextUnavailableNote, ContextTransientNote extends Content {}
-- Fetched for a run; never stored.
sig ThreadMessage, SearchResult, McpResult extends Content {}

abstract sig Sink {}
one sig InboxReceipt, ChatTurn, BrainSource, Outbox, LogLine, HomeFile extends Sink {}

sig Run {
  request: one Mention + DirectMessage,
  fetched: set ThreadMessage + SearchResult + McpResult,
  reply: lone MatrixReply,
  stores: Sink -> Content,
  memory: set Content
}

fun sentToMatrix: set Content {
  Mention + DirectMessage + MatrixReply + ContextUnavailableNote + ContextTransientNote
}

-- The 2795 ingest path (company-service.ts submit/collect/deliver).
pred ingest[r: Run] {
  InboxReceipt.(r.stores) in r.request + ContextUnavailableNote + ContextTransientNote
  ChatTurn.(r.stores) = InboxReceipt.(r.stores)
  BrainSource.(r.stores) in r.request
  Outbox.(r.stores) in r.reply
  no LogLine.(r.stores)
  no HomeFile.(r.stores)
  -- Fetched context reaches the model only through run memory.
  r.memory in r.fetched
}

-- The pre-2795 path appended fetched thread context to the receipt and the Brain capture.
pred legacyIngest[r: Run] {
  some r.fetched & ThreadMessage
  InboxReceipt.(r.stores) = r.request + (r.fetched & ThreadMessage)
  BrainSource.(r.stores) = r.request + (r.fetched & ThreadMessage)
}

assert OnlySentToMatrixIsStored {
  all r: Run | ingest[r] implies Sink.(r.stores) in sentToMatrix
}
check OnlySentToMatrixIsStored for 6

-- Non-vacuity: the model can express the defect it guards against (expect an instance).
run LegacyPathLeaks { some r: Run | legacyIngest[r] and not (Sink.(r.stores) in sentToMatrix) } for 4
-- Non-vacuity: a compliant run that read a thread exists (expect an instance).
run CompliantRunReadsThread { some r: Run | ingest[r] and some r.memory and some InboxReceipt.(r.stores) } for 4
