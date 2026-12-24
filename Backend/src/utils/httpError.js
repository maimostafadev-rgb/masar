class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    // The request handler uses this field to select the HTTP response status.
    this.statusCode = statusCode;
  }
}

module.exports = { HttpError };
