export function formatPackingListAutoDownloadError(error) {
  const sourceMessage = error instanceof Error ? error.message : String(error || "");
  const diagnosticMessage = stripAnsiControlSequences(sourceMessage);
  const rawMessage = sanitizePackingListAutomationErrorMessage(sourceMessage);
  const statusCode = Number(error?.statusCode || 500);

  if (/fileBase64|Excel|workbook|xlsx|xls|上传|文件/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "自动下载箱单 Excel 校验",
      message: rawMessage,
      detail: "请确认上传的是自动下载箱单 Excel，并且文件不是空文件。",
    };
  }

  if (/账号|密码|credentials|Unauthorized/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "自动下载箱单登录凭据",
      message: rawMessage,
      detail: "请先在页面保存 Infor Nexus 账号密码，再重新执行自动下载箱单。",
    };
  }

  const isInforHomeTimeout = error?.stage === "open-home"
    || /Homepage\.jsp\?nav=Homenav|Infor Nexus home navigation/i.test(diagnosticMessage);
  if (isInforHomeTimeout && /timeout/i.test(diagnosticMessage)) {
    const timeoutMs = Number(diagnosticMessage.match(/Timeout\s+(\d+)ms/i)?.[1] || 12000);
    const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
    return {
      statusCode: 504,
      stage: "打开 Infor Nexus 首页",
      message: `Infor Nexus 首页加载超时（单次等待 ${timeoutSeconds} 秒，已自动重试 2 次）。当前批次断点已保存，可继续执行未完成箱单。`,
      detail: "系统已使用短超时完成内部重试，并保留当前批次断点；可继续执行未完成的箱单。",
    };
  }

  return {
    statusCode,
    stage: "自动下载箱单",
    message: rawMessage || "自动下载箱单执行失败。",
    detail: "箱单下载链路执行失败；已记录当前批次和断点，可从未完成项目继续执行。",
  };
}

export function sanitizePackingListAutomationErrorMessage(value) {
  return stripAnsiControlSequences(value)
    .replace(/\r?\nCall log:[\s\S]*$/i, "")
    .trim();
}

function stripAnsiControlSequences(value) {
  return String(value || "")
    .replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
