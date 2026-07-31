export function formatPackingListDispatchAutomationError(error) {
  const rawMessage = error instanceof Error ? error.message : String(error || "");
  const statusCode = Number(error?.statusCode || 500);

  if (/fileBase64|Excel|workbook|xlsx|xls|上传|文件/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "Dispatch 自动化 Excel 校验",
      message: rawMessage,
      detail: "请确认上传的 Excel 包含 PO NUMBER 和 inv number，并且文件不是空文件。",
    };
  }

  if (/登录|账号|密码|用户名|User\s*ID|Username|Password|Access\s*Code|credentials|Unauthorized/i.test(rawMessage)) {
    return {
      statusCode: statusCode >= 400 && statusCode < 500 ? statusCode : 400,
      stage: "Dispatch 自动化登录凭据",
      message: rawMessage,
      detail: "请先在页面保存 Infor Nexus 账号密码，再重新执行 Dispatch 自动化。",
    };
  }

  return {
    statusCode,
    stage: "Dispatch 自动化",
    message: rawMessage || "Dispatch 自动化执行失败。",
    detail: "流程应从主页进入 Dispatches，按 PO 搜索单据，并在 Preview 中依次点击 Validate 与 Approve。可从批次断点重试失败单据。",
  };
}
