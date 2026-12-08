module scopes
/*
 * Spec 2773 auth and scope matrix (Studio v2 quality bar §9; owners WS-2, WS-11).
 * Mirrors the code:
 *   - token scopes: resolveTokenScopes (contracts/public-api/tokens.ts) drops every *.approve scope
 *   - minting: only an interactive owner session reaches POST /api/tokens (platform api-tokens/routes.ts)
 *   - exchange and refresh: issueApiAccessJwt copies the stored token's scopes and computers
 *   - admission: decideTokenCall (gateway public-api/token-admission.ts)
 *   - app and view grants: human-only scopes are never grantable to apps or views
 */

abstract sig Scope {}
one sig MemoryWrite, TokensManage, ViewsInstall, ChatsApprove, AgentsApprove extends Scope {}
sig Ordinary extends Scope {}

fun Approve: set Scope { ChatsApprove + AgentsApprove }
-- Never granted to an app or a view.
fun HumanOnly: set Scope { MemoryWrite + TokensManage + ViewsInstall + Approve }

sig Computer {}
sig Owner {}

abstract sig Principal { owner: one Owner }
sig Session extends Principal {}
sig Token extends Principal {
  scopes: set Scope,
  computers: some Computer,
  mintedBy: one Principal,
}
sig Revoked in Token {}

-- An access JWT from an exchange; a refresh is a later exchange of the same token.
sig AccessJwt {
  token: one Token,
  scp: set Scope,
  cmp: set Computer,
  refreshOf: lone AccessJwt,
}

abstract sig Holder { grants: set Scope }
sig App, View extends Holder {}

fact TokenScopes { all t: Token | no t.scopes & Approve }
fact Minting { all t: Token | t.mintedBy in Session and t.mintedBy.owner = t.owner }
fact Exchange {
  all j: AccessJwt | j.token not in Revoked and j.scp = j.token.scopes and j.cmp = j.token.computers
  all j: AccessJwt | some j.refreshOf implies j.refreshOf.token = j.token
  no j: AccessJwt | j in j.^refreshOf
}
fact Grants { all h: Holder | no h.grants & HumanOnly }

-- What the gateway admits for one call.
pred admits[j: AccessJwt, s: Scope, c: Computer] {
  s in j.scp
  s not in Approve
  c in j.cmp
  j.token not in Revoked
}

assert NoEscalationByExchangeOrRefresh {
  all j: AccessJwt | j.scp in j.token.scopes and j.cmp in j.token.computers
  all j: AccessJwt | some j.refreshOf implies j.scp in j.refreshOf.scp
}
assert AppOrViewNeverHoldsMemoryWrite { no h: Holder | MemoryWrite in h.grants }
assert NoTokenEverApproves { all j: AccessJwt, c: Computer | not admits[j, ChatsApprove, c] and not admits[j, AgentsApprove, c] }
assert TokensCannotMintTokens { no t: Token | t.mintedBy in Token }
assert TokenIsComputerBound { all j: AccessJwt, s: Scope, c: Computer | admits[j, s, c] implies c in j.token.computers }
assert RevokedAdmitsNothing { all j: AccessJwt, s: Scope, c: Computer | j.token in Revoked implies not admits[j, s, c] }

check NoEscalationByExchangeOrRefresh for 6
check AppOrViewNeverHoldsMemoryWrite for 6
check NoTokenEverApproves for 6
check TokensCannotMintTokens for 6
check TokenIsComputerBound for 6
check RevokedAdmitsNothing for 6

-- Not vacuous: a live token can be admitted, and an admin-like token can manage tokens.
run SomeCallAdmitted { some j: AccessJwt, s: Scope, c: Computer | admits[j, s, c] and TokensManage in j.scp } for 4
