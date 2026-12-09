export class ValidationError extends Error{
  constructor(message='Invalid request'){super(message);this.name='ValidationError';}
}
export class NotFoundError extends Error{
  constructor(message='Record not found'){super(message);this.name='NotFoundError';}
}
export class ConflictError extends Error{
  constructor(message='Request conflicts with current state'){super(message);this.name='ConflictError';}
}
export class RequestTooLargeError extends Error{
  constructor(message='Request too large'){super(message);this.name='RequestTooLargeError';}
}
