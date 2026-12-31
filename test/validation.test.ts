import { describe, expect, it } from "vitest";
import type { FormValues } from "../src/domain";
import {
  bodyMaxLength,
  emptyValues,
  readFormValues,
  readPrefill,
  titleMaxLength,
  validate,
} from "../src/form/validation";

const valid: FormValues = {
  ...emptyValues,
  category: "bug",
  title: "Playback stops",
  body: "Playback stops after ten minutes.",
};

describe("validate", () => {
  it("accepts a minimal post and drops empty optional fields", () => {
    expect(validate(valid)).toEqual({
      ok: true,
      post: { category: "bug", title: "Playback stops", body: "Playback stops after ten minutes." },
    });
  });

  it("normalizes whitespace and keeps optional fields", () => {
    const result = validate({
      ...valid,
      title: "  Playback\n stops ",
      body: "line one\r\nline two  ",
      name: " Taro ",
      email: " taro@example.com ",
      appVersion: "2.4.1+120",
      platform: "ios",
    });
    expect(result).toEqual({
      ok: true,
      post: {
        category: "bug",
        title: "Playback stops",
        body: "line one\nline two",
        name: "Taro",
        email: "taro@example.com",
        appVersion: "2.4.1+120",
        platform: "ios",
      },
    });
  });

  it("reports every invalid field", () => {
    const result = validate({
      category: "spam",
      title: " ",
      body: "short",
      name: "n".repeat(51),
      email: "not-an-email",
      appVersion: "2.4<script>",
      platform: "windows",
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        category: "invalidChoice",
        title: "required",
        body: "tooShort",
        name: "tooLong",
        email: "invalidEmail",
        appVersion: "invalidVersion",
        platform: "invalidChoice",
      },
    });
  });

  it("counts code points, so Japanese gets the same length allowance", () => {
    expect(validate({ ...valid, title: "あ".repeat(titleMaxLength) }).ok).toBe(true);
    expect(validate({ ...valid, title: "あ".repeat(titleMaxLength + 1) })).toMatchObject({
      ok: false,
      errors: { title: "tooLong" },
    });
    expect(validate({ ...valid, body: "x".repeat(bodyMaxLength + 1) })).toMatchObject({
      ok: false,
      errors: { body: "tooLong" },
    });
  });
});

describe("readPrefill", () => {
  it("prefills category, version and platform from the app's link", () => {
    const params = new URLSearchParams("category=preset&version=2.4.1&platform=Android");
    expect(readPrefill(params)).toEqual({
      ...emptyValues,
      category: "preset",
      appVersion: "2.4.1",
      platform: "android",
    });
  });

  it("drops values that would not validate", () => {
    const params = new URLSearchParams("category=admin&version=%3Cb%3E&platform=web");
    expect(readPrefill(params)).toEqual(emptyValues);
  });
});

describe("readFormValues", () => {
  it("treats missing and file fields as empty", () => {
    const form = new FormData();
    form.set("title", "Hello");
    form.set("body", new Blob(["file"]), "body.txt");
    expect(readFormValues(form)).toEqual({ ...emptyValues, title: "Hello" });
  });
});
