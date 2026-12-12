import type { ReviewerFinding,ReviewerRecord } from "@agent-studio/contracts";
/** Reviewer metadata uses the existing SQLite transaction/event owner. */
export interface ReviewerRepository {
 review(id:string):ReviewerRecord|undefined;
 reviews(sessionId:string):ReviewerRecord[];
 saveReview(value:ReviewerRecord):void;
 finding(id:string):ReviewerFinding|undefined;
 findings(reviewId:string):ReviewerFinding[];
 saveFinding(value:ReviewerFinding):void;
}
