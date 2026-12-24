/**
 * s added when a picture is asked for by time. Files round the time of a picture to a microsecond or
 * even a millisecond, so asking for its exact moment can give the picture before it.
 */
export const PICTURE_SLACK = 0.0006;
