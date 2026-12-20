export const API_TOKEN_TEXT = /dnt_[0-9A-Za-z]{4,}(?:_[A-Za-z0-9_-]*)?/g;
export const hideApiTokens = (text, mark = '[hidden]') => String(text ?? '').replace(API_TOKEN_TEXT, mark);
