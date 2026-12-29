/**
 * The most bytes the RDS Data API answers one statement with (`DbPort.maxAnswerBytes`): 1 MiB, by AWS's documentation. A
 * module of its own: the contract helpers read it where the port's own imports, the app's seam among them, may not load.
 */
export const DATA_API_MAX_ANSWER_BYTES = 1024 * 1024
