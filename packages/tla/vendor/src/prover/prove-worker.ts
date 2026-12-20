import { TlaProverError } from "../errors";
import { getParentPort } from "../worker";
import { decide } from "./deciders";
import type { DecideRequest, DecideResponse } from "./decide-pool";

const getResponse = async (request: DecideRequest): Promise<DecideResponse> => {
  try {
    return await decide(request.prover, request.text, { timeLimitMs: request.timeLimitMs });
  } catch (error) {
    if (error instanceof TlaProverError) return { error: error.message };
    throw error;
  }
};

void getParentPort<DecideRequest>().then((parent) => {
  parent.addEventListener("message", (event) => {
    void getResponse(event.data).then((response) => parent.postMessage(response));
  });
  parent.start?.();
});
