class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = "NotFoundError";
  }
}

class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConflictError";
  }
}

class ForbiddenError extends Error {
  constructor(message) {
    super(message);
    this.name = "ForbiddenError";
  }
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

const STATUS_BY_ERROR = [
  [NotFoundError, 404],
  [ConflictError, 409],
  [ForbiddenError, 403],
  [ValidationError, 400],
];

// Maps service errors to HTTP responses; anything unexpected is logged and reported as a 500.
const sendServiceError = (res, error, fallbackMessage, logger) => {
  const match = STATUS_BY_ERROR.find(([type]) => error instanceof type);
  if (match) return res.status(match[1]).send({ status: "Failed", msg: error.message });
  logger.error(fallbackMessage, error);
  return res.status(500).send(fallbackMessage);
};

module.exports = { NotFoundError, ConflictError, ForbiddenError, ValidationError, sendServiceError };
