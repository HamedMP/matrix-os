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


/*
 * WS-11 org roles, guests and FDE engagements (spec 2789 §9; ENG-767).
 * Mirrors packages/platform/src/fde-fleet/permissions.ts (fleetPermissionsFor) and the
 * team routes: team.admin is a human-only scope (org admins in a session, never an app,
 * view or token); a guest on an org-owned app is view-only with a required expiry (F1);
 * an FDE engagement grants fleet work but never member data or the payer decision.
 */
one sig TeamAdmin extends Scope {}
fact TeamAdminIsHumanOnly {
  all h: Holder | TeamAdmin not in h.grants
  all t: Token | TeamAdmin not in t.scopes
}

sig Org {}
abstract sig OrgRole {}
one sig OrgAdmin, OrgMember extends OrgRole {}
sig Membership { org: one Org, person: one Owner, role: one OrgRole }
fact OneMembershipPerPersonAndOrg { all disj a, b: Membership | not (a.org = b.org and a.person = b.person) }

abstract sig EngagementState {}
one sig Invited, Active, ReadOnly, Ended extends EngagementState {}
sig Engagement { eorg: one Org, fde: one Owner, state: one EngagementState }
fact OneEngagementPerFdeAndOrg { all disj a, b: Engagement | not (a.eorg = b.eorg and a.fde = b.fde) }
-- An FDE joins through an fde invite, always as a member.
fact FdeIsMember { all e: Engagement | some m: Membership | m.org = e.eorg and m.person = e.fde and m.role = OrgMember }

abstract sig FleetPerm {}
one sig FleetRead, FleetProvision, FleetRollout, AppsInstall, PayerRequest, PayerDecide,
  MemberChatsRead, MemberFilesRead, MemberBrainRead extends FleetPerm {}
fun MemberData: set FleetPerm { MemberChatsRead + MemberFilesRead + MemberBrainRead }

-- fleetPermissionsFor: an engagement decides first; otherwise the org role.
fun perms[o: Owner, g: Org]: set FleetPerm {
  let e = { x: Engagement | x.eorg = g and x.fde = o }, m = { x: Membership | x.org = g and x.person = o } |
    some e implies (
      e.state = Active implies (FleetRead + FleetProvision + FleetRollout + AppsInstall + PayerRequest)
      else (e.state = ReadOnly implies FleetRead else none))
    else (m.role = OrgAdmin implies (FleetRead + FleetProvision + FleetRollout + AppsInstall + PayerRequest + PayerDecide) else none)
}

abstract sig Level {}
one sig ViewLevel, UseLevel, EditLevel, OwnLevel extends Level {}
sig Guest { gorg: one Org, level: one Level, expires: lone Int }
-- F1: a guest is view-only and always expires (at most 90 days).
fact GuestBounds { all g: Guest | g.level = ViewLevel and some g.expires }

assert NoMemberDataForAnyone { all o: Owner, g: Org | no perms[o, g] & MemberData }
assert FdeNeverDecidesPayer { all e: Engagement | PayerDecide not in perms[e.fde, e.eorg] }
assert EndedOrInvitedFdeHasNothing { all e: Engagement | e.state in Invited + Ended implies no perms[e.fde, e.eorg] }
assert OnlyAdminsOrFdesProvision { all o: Owner, g: Org | FleetProvision in perms[o, g] implies
  (some m: Membership | m.org = g and m.person = o and m.role = OrgAdmin) or (some e: Engagement | e.eorg = g and e.fde = o and e.state = Active) }
assert GuestsOnlyView { all g: Guest | g.level = ViewLevel }
assert NoTokenManagesTeam { all j: AccessJwt | TeamAdmin not in j.scp }

check NoMemberDataForAnyone for 5
check FdeNeverDecidesPayer for 5
check EndedOrInvitedFdeHasNothing for 5
check OnlyAdminsOrFdesProvision for 5
check GuestsOnlyView for 5
check NoTokenManagesTeam for 6

-- Not vacuous: an active FDE can provision, and a customer admin can decide the payer.
run FdeProvisionsAndAdminDecides {
  some e: Engagement, m: Membership | e.state = Active and FleetProvision in perms[e.fde, e.eorg]
    and m.role = OrgAdmin and PayerDecide in perms[m.person, m.org]
} for 4
