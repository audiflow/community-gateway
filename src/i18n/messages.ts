import type { Category, Locale, Platform } from "../domain";
import type { FieldError } from "../form/validation";

export interface Messages {
  pageTitle: string;
  intro: string;
  publicNotice: string;
  fields: {
    category: string;
    title: string;
    body: string;
    name: string;
    nameHint: string;
    email: string;
    emailHint: string;
    appVersion: string;
    platform: string;
  };
  categories: Readonly<Record<Category, string>>;
  platforms: Readonly<Record<Platform, string>>;
  platformUnset: string;
  optional: string;
  submit: string;
  switchLanguage: string;
  errorSummary: string;
  errors: Readonly<Record<FieldError, string>>;
  humanCheckFailed: string;
  rateLimited: string;
  postFailed: string;
  badRequest: string;
  thanksTitle: string;
  thanksBody: string;
  thanksLink: string;
  thanksEmail: string;
  postAnother: string;
}

const en: Messages = {
  pageTitle: "Contact audiflow",
  intro:
    "Ask a question, report a bug, or request a feature or a podcast preset. No account needed.",
  publicNotice:
    "Your title, message and name (if given) are posted publicly in GitHub Discussions. Your email address is never published.",
  fields: {
    category: "Category",
    title: "Title",
    body: "Message",
    name: "Name",
    nameHint: "Shown publicly with your post.",
    email: "Email",
    emailHint: "Kept private. Used only to tell you about replies.",
    appVersion: "App version",
    platform: "Platform",
  },
  categories: {
    question: "Usage question",
    bug: "Bug report",
    feature: "Feature request",
    preset: "Preset request",
  },
  platforms: { ios: "iOS", android: "Android", other: "Other" },
  platformUnset: "Not specified",
  optional: "optional",
  submit: "Post",
  switchLanguage: "日本語",
  errorSummary: "Please fix the highlighted fields.",
  errors: {
    required: "This field is required.",
    tooShort: "This is too short.",
    tooLong: "This is too long.",
    invalidChoice: "Choose one of the options.",
    invalidEmail: "Enter a valid email address.",
    invalidVersion: "Use only letters, digits, dots, dashes and plus signs.",
  },
  humanCheckFailed: "The spam check did not pass. Please complete it and post again.",
  rateLimited: "You have posted several times in a short while. Please try again later.",
  postFailed:
    "We could not post your message right now. Nothing was lost: your text is below. Please try again in a few minutes.",
  badRequest: "The form could not be read. Please reload the page and try again.",
  thanksTitle: "Thank you",
  thanksBody: "Your post is now public.",
  thanksLink: "View your post on GitHub",
  thanksEmail: "We will email you when someone replies.",
  postAnother: "Post something else",
};

const ja: Messages = {
  pageTitle: "audiflow へのお問い合わせ",
  intro:
    "使い方の質問、不具合の報告、機能やポッドキャストのプリセットの要望を送れます。アカウントは不要です。",
  publicNotice:
    "タイトル、本文、お名前（入力した場合）は GitHub Discussions で公開されます。メールアドレスは公開されません。",
  fields: {
    category: "種類",
    title: "タイトル",
    body: "本文",
    name: "お名前",
    nameHint: "投稿と一緒に公開されます。",
    email: "メールアドレス",
    emailHint: "公開されません。返信のお知らせにだけ使います。",
    appVersion: "アプリのバージョン",
    platform: "プラットフォーム",
  },
  categories: {
    question: "使い方の質問",
    bug: "不具合の報告",
    feature: "機能の要望",
    preset: "プリセットの要望",
  },
  platforms: { ios: "iOS", android: "Android", other: "その他" },
  platformUnset: "指定なし",
  optional: "任意",
  submit: "送信",
  switchLanguage: "English",
  errorSummary: "入力内容を確認してください。",
  errors: {
    required: "入力してください。",
    tooShort: "短すぎます。",
    tooLong: "長すぎます。",
    invalidChoice: "選択肢から選んでください。",
    invalidEmail: "正しいメールアドレスを入力してください。",
    invalidVersion: "英数字、ピリオド、ハイフン、プラス記号のみ使えます。",
  },
  humanCheckFailed: "スパム対策の確認が完了していません。確認してからもう一度送信してください。",
  rateLimited: "短い間に何度も送信されています。しばらくしてからもう一度お試しください。",
  postFailed:
    "現在、投稿できませんでした。入力内容は下に残っています。数分後にもう一度お試しください。",
  badRequest: "フォームを読み取れませんでした。ページを再読み込みしてもう一度お試しください。",
  thanksTitle: "ありがとうございました",
  thanksBody: "投稿が公開されました。",
  thanksLink: "GitHub で投稿を見る",
  thanksEmail: "返信があったらメールでお知らせします。",
  postAnother: "別の投稿をする",
};

const catalog: Readonly<Record<Locale, Messages>> = { en, ja };

export function messagesFor(locale: Locale): Messages {
  return catalog[locale];
}
