"""Jessca FTY/TC 发票身份预检与批次级配组。"""

from dataclasses import dataclass
import os
import re
from collections import defaultdict
from typing import DefaultDict, Dict, Iterable, List, Sequence, Set, Tuple


_STANDARD_INVOICE_NUMBER_PATTERN = re.compile(
    r"(?<!\d)(\d{2})[-_.\s]+(\d{2})[-_.\s]+(\d{2})[-_.\s]+(\d{4})(?!\d)"
)


@dataclass(frozen=True)
class InvoiceIdentityCandidate:
    """一个物理源文件提供的发票身份信息。"""

    side: str
    source_file: str
    internal_numbers: Tuple[str, ...]
    filename_numbers: Tuple[str, ...]
    business_fingerprint: Tuple[Tuple[str, str, str], ...]
    diagnostics: Tuple[str, ...]

    @property
    def usable_internal_number(self) -> str:
        return self.internal_numbers[0] if len(self.internal_numbers) == 1 else ""

    @property
    def usable_filename_number(self) -> str:
        return self.filename_numbers[0] if len(self.filename_numbers) == 1 else ""


@dataclass(frozen=True)
class ResolvedInvoiceIdentityGroup:
    """一组已经匹配或明确保持未匹配的 FTY/TC 源文件。"""

    fty_candidates: Tuple[InvoiceIdentityCandidate, ...]
    tc_candidates: Tuple[InvoiceIdentityCandidate, ...]
    match_basis: str
    match_value: str
    diagnostics: Tuple[str, ...]


@dataclass(frozen=True)
class InvoiceIdentityResolution:
    """一次批次级身份解析的有序结果。"""

    groups: Tuple[ResolvedInvoiceIdentityGroup, ...]


@dataclass(frozen=True)
class _ResolvedCandidateIndexes:
    fty_indexes: Tuple[int, ...]
    tc_indexes: Tuple[int, ...]
    match_basis: str
    match_value: str


def _normalize_invoice_number(value: object) -> str:
    text = str(value or "").lstrip("`'").strip()
    if not text:
        return ""
    match = re.fullmatch(
        r"(\d{2})[-_./\s]+(\d{2})[-_./\s]+(\d{2})[-_./\s]+(\d{4})",
        text,
    )
    if match:
        return "-".join(match.groups())
    return text.upper()


def _extract_filename_invoice_numbers(source_file: str) -> Tuple[str, ...]:
    filename = os.path.basename(str(source_file or ""))
    matches = {
        "-".join(match.groups())
        for match in _STANDARD_INVOICE_NUMBER_PATTERN.finditer(filename)
    }
    return tuple(sorted(matches))


def _normalize_business_fingerprint(
    business_keys: Iterable[Tuple[str, str, str]],
) -> Tuple[Tuple[str, str, str], ...]:
    normalized_keys = [
        tuple(str(value or "").strip().upper() for value in business_key)
        for business_key in business_keys
    ]
    if not normalized_keys or any(not all(business_key) for business_key in normalized_keys):
        return ()
    return tuple(sorted(normalized_keys))


def build_invoice_identity_candidate(
    side: str,
    source_file: str,
    internal_numbers: Iterable[str],
    business_keys: Iterable[Tuple[str, str, str]],
) -> InvoiceIdentityCandidate:
    """规范化单个文件的身份信息，并产生不依赖另一侧文件的诊断。"""

    normalized_side = str(side or "").strip().upper()
    if normalized_side not in {"FTY", "TC"}:
        raise ValueError("side 必须是 FTY 或 TC")

    normalized_internal_numbers = tuple(
        sorted(
            {
                normalized
                for value in internal_numbers
                if (normalized := _normalize_invoice_number(value))
            }
        )
    )
    filename_numbers = _extract_filename_invoice_numbers(source_file)
    diagnostics = []
    if not normalized_internal_numbers:
        diagnostics.append(f"{normalized_side} 表内 Invoice Number 缺失")
    elif len(normalized_internal_numbers) > 1:
        diagnostics.append(
            f"{normalized_side} 表内 Invoice Number 不唯一："
            f"{'、'.join(normalized_internal_numbers)}"
        )

    if len(filename_numbers) > 1:
        diagnostics.append(
            f"{normalized_side} 文件名 Invoice Number 不唯一："
            f"{'、'.join(filename_numbers)}"
        )

    if len(normalized_internal_numbers) == 1 and len(filename_numbers) == 1:
        internal_number = normalized_internal_numbers[0]
        filename_number = filename_numbers[0]
        if internal_number != filename_number:
            diagnostics.append(
                f"{normalized_side} 文件名与表内 Invoice Number 不一致："
                f"文件名={filename_number}；表内={internal_number}"
            )

    return InvoiceIdentityCandidate(
        side=normalized_side,
        source_file=os.path.basename(str(source_file or "")),
        internal_numbers=normalized_internal_numbers,
        filename_numbers=filename_numbers,
        business_fingerprint=_normalize_business_fingerprint(business_keys),
        diagnostics=tuple(diagnostics),
    )


def _append_unique(messages: List[str], message: str) -> None:
    if message and message not in messages:
        messages.append(message)


def _candidate_indexes_by_value(
    candidates: Sequence[InvoiceIdentityCandidate],
    consumed_indexes: Set[int],
    attribute: str,
) -> Dict[object, List[int]]:
    indexes_by_value: DefaultDict[object, List[int]] = defaultdict(list)
    for index, candidate in enumerate(candidates):
        if index in consumed_indexes:
            continue
        value = getattr(candidate, attribute)
        if value:
            indexes_by_value[value].append(index)
    return dict(indexes_by_value)


def _record_resolved_group(
    resolved_indexes: List[_ResolvedCandidateIndexes],
    consumed_fty: Set[int],
    consumed_tc: Set[int],
    fty_indexes: Iterable[int],
    tc_indexes: Iterable[int],
    match_basis: str,
    match_value: str,
) -> None:
    normalized_fty_indexes = tuple(fty_indexes)
    normalized_tc_indexes = tuple(tc_indexes)
    resolved_indexes.append(
        _ResolvedCandidateIndexes(
            fty_indexes=normalized_fty_indexes,
            tc_indexes=normalized_tc_indexes,
            match_basis=match_basis,
            match_value=match_value,
        )
    )
    consumed_fty.update(normalized_fty_indexes)
    consumed_tc.update(normalized_tc_indexes)


def _match_internal_number_groups(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    consumed_fty: Set[int],
    consumed_tc: Set[int],
    resolved_indexes: List[_ResolvedCandidateIndexes],
) -> None:
    fty_by_number = _candidate_indexes_by_value(
        fty_candidates,
        consumed_fty,
        "usable_internal_number",
    )
    tc_by_number = _candidate_indexes_by_value(
        tc_candidates,
        consumed_tc,
        "usable_internal_number",
    )
    for invoice_number, fty_indexes in fty_by_number.items():
        tc_indexes = tc_by_number.get(invoice_number, [])
        if tc_indexes:
            _record_resolved_group(
                resolved_indexes,
                consumed_fty,
                consumed_tc,
                fty_indexes,
                tc_indexes,
                "internal_number",
                str(invoice_number),
            )


def _match_filename_number_groups(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    consumed_fty: Set[int],
    consumed_tc: Set[int],
    resolved_indexes: List[_ResolvedCandidateIndexes],
    extra_fty_diagnostics: DefaultDict[int, List[str]],
    extra_tc_diagnostics: DefaultDict[int, List[str]],
) -> None:
    fty_by_number = _candidate_indexes_by_value(
        fty_candidates,
        consumed_fty,
        "usable_filename_number",
    )
    tc_by_number = _candidate_indexes_by_value(
        tc_candidates,
        consumed_tc,
        "usable_filename_number",
    )
    for invoice_number, fty_indexes in fty_by_number.items():
        tc_indexes = tc_by_number.get(invoice_number, [])
        if not tc_indexes:
            continue
        fty_internal_numbers = {
            fty_candidates[index].usable_internal_number
            for index in fty_indexes
            if fty_candidates[index].usable_internal_number
        }
        tc_internal_numbers = {
            tc_candidates[index].usable_internal_number
            for index in tc_indexes
            if tc_candidates[index].usable_internal_number
        }
        if len(fty_internal_numbers) > 1 or len(tc_internal_numbers) > 1:
            message = (
                f"文件名 Invoice Number={invoice_number} 候选存在冲突表内号，"
                "未自动配组"
            )
            for index in fty_indexes:
                _append_unique(extra_fty_diagnostics[index], message)
            for index in tc_indexes:
                _append_unique(extra_tc_diagnostics[index], message)
            continue
        _record_resolved_group(
            resolved_indexes,
            consumed_fty,
            consumed_tc,
            fty_indexes,
            tc_indexes,
            "filename_number",
            str(invoice_number),
        )


def _match_business_fingerprint_groups(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    consumed_fty: Set[int],
    consumed_tc: Set[int],
    resolved_indexes: List[_ResolvedCandidateIndexes],
    extra_fty_diagnostics: DefaultDict[int, List[str]],
    extra_tc_diagnostics: DefaultDict[int, List[str]],
) -> None:
    fty_by_fingerprint = _candidate_indexes_by_value(
        fty_candidates,
        consumed_fty,
        "business_fingerprint",
    )
    tc_by_fingerprint = _candidate_indexes_by_value(
        tc_candidates,
        consumed_tc,
        "business_fingerprint",
    )
    for fingerprint, fty_indexes in fty_by_fingerprint.items():
        tc_indexes = tc_by_fingerprint.get(fingerprint, [])
        if not tc_indexes:
            continue
        if len(fty_indexes) != 1 or len(tc_indexes) != 1:
            message = (
                "业务指纹候选不唯一："
                f"FTY={len(fty_indexes)} 个；TC={len(tc_indexes)} 个，未自动配组"
            )
            for index in fty_indexes:
                _append_unique(extra_fty_diagnostics[index], message)
            for index in tc_indexes:
                _append_unique(extra_tc_diagnostics[index], message)
            continue
        _record_resolved_group(
            resolved_indexes,
            consumed_fty,
            consumed_tc,
            fty_indexes,
            tc_indexes,
            "business_fingerprint",
            "PO+Article+Style",
        )


def _build_group_diagnostics(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    resolved_group: _ResolvedCandidateIndexes,
    extra_fty_diagnostics: DefaultDict[int, List[str]],
    extra_tc_diagnostics: DefaultDict[int, List[str]],
) -> Tuple[str, ...]:
    messages: List[str] = []
    if resolved_group.match_basis == "filename_number":
        _append_unique(
            messages,
            f"配组依据：文件名 Invoice Number={resolved_group.match_value}",
        )
    elif resolved_group.match_basis == "business_fingerprint":
        _append_unique(messages, "配组依据：唯一业务指纹 PO+Article+Style")

    for index in resolved_group.fty_indexes:
        for diagnostic in fty_candidates[index].diagnostics:
            _append_unique(messages, diagnostic)
        for diagnostic in extra_fty_diagnostics[index]:
            _append_unique(messages, diagnostic)
    for index in resolved_group.tc_indexes:
        for diagnostic in tc_candidates[index].diagnostics:
            _append_unique(messages, diagnostic)
        for diagnostic in extra_tc_diagnostics[index]:
            _append_unique(messages, diagnostic)

    fty_internal_numbers = {
        fty_candidates[index].usable_internal_number
        for index in resolved_group.fty_indexes
        if fty_candidates[index].usable_internal_number
    }
    tc_internal_numbers = {
        tc_candidates[index].usable_internal_number
        for index in resolved_group.tc_indexes
        if tc_candidates[index].usable_internal_number
    }
    if len(fty_internal_numbers) == 1 and len(tc_internal_numbers) == 1:
        fty_number = next(iter(fty_internal_numbers))
        tc_number = next(iter(tc_internal_numbers))
        if fty_number != tc_number:
            _append_unique(
                messages,
                "FTY/TC 表内 Invoice Number 不一致："
                f"FTY={fty_number}；TC={tc_number}",
            )
    return tuple(messages)


def _materialize_resolved_group(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    resolved_group: _ResolvedCandidateIndexes,
    extra_fty_diagnostics: DefaultDict[int, List[str]],
    extra_tc_diagnostics: DefaultDict[int, List[str]],
) -> ResolvedInvoiceIdentityGroup:
    return ResolvedInvoiceIdentityGroup(
        fty_candidates=tuple(fty_candidates[index] for index in resolved_group.fty_indexes),
        tc_candidates=tuple(tc_candidates[index] for index in resolved_group.tc_indexes),
        match_basis=resolved_group.match_basis,
        match_value=resolved_group.match_value,
        diagnostics=_build_group_diagnostics(
            fty_candidates,
            tc_candidates,
            resolved_group,
            extra_fty_diagnostics,
            extra_tc_diagnostics,
        ),
    )


def _order_resolved_groups(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
    resolved_indexes: Sequence[_ResolvedCandidateIndexes],
    extra_fty_diagnostics: DefaultDict[int, List[str]],
    extra_tc_diagnostics: DefaultDict[int, List[str]],
) -> List[ResolvedInvoiceIdentityGroup]:
    group_by_fty_index: Dict[int, int] = {}
    group_by_tc_index: Dict[int, int] = {}
    for group_index, resolved_group in enumerate(resolved_indexes):
        for candidate_index in resolved_group.fty_indexes:
            group_by_fty_index[candidate_index] = group_index
        for candidate_index in resolved_group.tc_indexes:
            group_by_tc_index[candidate_index] = group_index

    ordered_groups: List[ResolvedInvoiceIdentityGroup] = []
    emitted_group_indexes: Set[int] = set()
    for index, _candidate in enumerate(fty_candidates):
        matched_group_index = group_by_fty_index.get(index)
        if matched_group_index is not None:
            if matched_group_index not in emitted_group_indexes:
                ordered_groups.append(
                    _materialize_resolved_group(
                        fty_candidates,
                        tc_candidates,
                        resolved_indexes[matched_group_index],
                        extra_fty_diagnostics,
                        extra_tc_diagnostics,
                    )
                )
                emitted_group_indexes.add(matched_group_index)
            continue
        unmatched = _ResolvedCandidateIndexes((index,), (), "unmatched", "")
        ordered_groups.append(
            _materialize_resolved_group(
                fty_candidates,
                tc_candidates,
                unmatched,
                extra_fty_diagnostics,
                extra_tc_diagnostics,
            )
        )

    for index, _candidate in enumerate(tc_candidates):
        matched_group_index = group_by_tc_index.get(index)
        if matched_group_index is not None:
            if matched_group_index not in emitted_group_indexes:
                ordered_groups.append(
                    _materialize_resolved_group(
                        fty_candidates,
                        tc_candidates,
                        resolved_indexes[matched_group_index],
                        extra_fty_diagnostics,
                        extra_tc_diagnostics,
                    )
                )
                emitted_group_indexes.add(matched_group_index)
            continue
        unmatched = _ResolvedCandidateIndexes((), (index,), "unmatched", "")
        ordered_groups.append(
            _materialize_resolved_group(
                fty_candidates,
                tc_candidates,
                unmatched,
                extra_fty_diagnostics,
                extra_tc_diagnostics,
            )
        )
    return ordered_groups


def resolve_invoice_identities(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
) -> InvoiceIdentityResolution:
    """按可解释证据分层配组；证据不唯一时保留未匹配。"""

    resolved_indexes: List[_ResolvedCandidateIndexes] = []
    consumed_fty: Set[int] = set()
    consumed_tc: Set[int] = set()
    extra_fty_diagnostics: DefaultDict[int, List[str]] = defaultdict(list)
    extra_tc_diagnostics: DefaultDict[int, List[str]] = defaultdict(list)

    _match_internal_number_groups(
        fty_candidates,
        tc_candidates,
        consumed_fty,
        consumed_tc,
        resolved_indexes,
    )
    _match_filename_number_groups(
        fty_candidates,
        tc_candidates,
        consumed_fty,
        consumed_tc,
        resolved_indexes,
        extra_fty_diagnostics,
        extra_tc_diagnostics,
    )
    _match_business_fingerprint_groups(
        fty_candidates,
        tc_candidates,
        consumed_fty,
        consumed_tc,
        resolved_indexes,
        extra_fty_diagnostics,
        extra_tc_diagnostics,
    )

    ordered_groups = _order_resolved_groups(
        fty_candidates,
        tc_candidates,
        resolved_indexes,
        extra_fty_diagnostics,
        extra_tc_diagnostics,
    )
    return InvoiceIdentityResolution(groups=tuple(ordered_groups))
