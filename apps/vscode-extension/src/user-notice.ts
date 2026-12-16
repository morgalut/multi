/** Nothing failed and nothing was started: tell the user, but do not record an operation failure.
 * Never use this for denied approvals, policy refusals or provider/runtime errors. */
export class UserNotice extends Error{}
