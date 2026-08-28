export function formatInspectionReportAutoDownloadError(error) {
  const sourceMessage = error instanceof Error ? error.message : String(error || "");
  const rawMessage = sanitizeInspectionReportAutomationErrorMessage(sourceMessage);
  const statusCode = Number(error?.statusCode || 500);

  if (error?.noResults || error?.code === "TRADEBEYOND_REPORT_DATE_NO_RESULTS") {
    return {
      statusCode: 200,
      stage: "TradeBeyond 筛选结果",
      message: rawMessage || "当前筛选条件下没有验货报告。",
      detail: "这属于业务空结果，不是小助手或服务器故障；请调整日期、验货人或工厂后重试。",
    };
  }

  if (/fileBase64|Excel|workbook|xlsx|xls|上传|文件/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "自动下载验货报告 Excel 校验",
      message: rawMessage,
      detail: "请确认上传的是自动下载验货报告 Excel，并且文件不是空文件。",
    };
  }

  if (/账号|密码|credentials|Unauthorized/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "自动下载验货报告登录凭据",
      message: rawMessage,
      detail: "请先在页面保存 TradeBeyond 账号密码，再重新执行验货报告下载。",
    };
  }

  if (
    error?.checkpointStatus === "interrupted"
    || /Session Expired|session\s*(?:has\s*)?expired|会话.*(?:过期|失效)|page.*closed|browser.*closed|context.*closed|ECONNRESET|socket hang up/i.test(rawMessage)
  ) {
    return {
      statusCode: statusCode >= 500 ? statusCode : 503,
      stage: "TradeBeyond 下载会话中断",
      message: "验货报告下载已中断，已完成项目和文件已保存。",
      detail: "请确认本地自动化小助手正在运行，然后从当前批次继续未完成项目。",
    };
  }

  return {
    statusCode,
    stage: "自动下载验货报告",
    message: rawMessage || "自动下载验货报告执行失败。",
    detail: "验货报告下载链路执行失败；已记录当前批次和断点，可从未完成项目继续执行。",
  };
}

export function sanitizeInspectionReportAutomationErrorMessage(value) {
  return stripAnsiControlSequences(value)
    .replace(/\r?\nCall log:[\s\S]*$/i, "")
    .trim();
}

function stripAnsiControlSequences(value) {
  return String(value || "")
    .replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
