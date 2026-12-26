# SPDX-License-Identifier: AGPL-3.0-only
"""Z3 checks of arithmetic models. Each free variable ranges over its entire sort.
Run from the repository root. This is not a verifier for JavaScript or Zotero.
"""
from pathlib import Path
import re
import sys

# Prefer the optional project-local install, then a configured Python environment.
if Path("build/proof-tools/z3").is_dir():
    sys.path.insert(0, str(Path("build/proof-tools").resolve()))

from z3 import (And, Bool, Concat, If, Ints, IntToStr, Length, Not, Or, Reals, Solver,
                StringVal, SubString, get_version_string, sat, unsat)


def constant(module, name):
    text = Path("src", module + ".ts").read_text(encoding="utf8")
    return int(re.search(rf"\b{name} = (\d+)\b", text)[1])


def prove(name, pre, post):
    solver = Solver()
    solver.set(timeout=5000)
    solver.add(pre)
    if solver.check() != sat:
        raise AssertionError(f"{name}: inconsistent or undecided assumptions")
    solver.add(Not(post))
    answer = solver.check()
    if answer != unsat:
        raise AssertionError(f"{name}: {answer} {solver.model() if answer == sat else solver.reason_unknown()}")
    print("UNSAT", name)


print("Z3", get_version_string())
# sourceCandidateIndices: monotone ends give a cut k, monotone starts give a cut j.
n, lo, hi, i, k, j = Ints("n lo hi i k j")
bounds = And(0 <= lo, lo <= k, k <= hi, hi <= n)
prove("binary search entry", And(0 <= k, k <= n, lo == 0, hi == n), bounds)
mid = (lo + hi) / 2
left, right = If(mid < k, mid + 1, lo), If(mid < k, hi, mid)
prove("binary search step and termination", And(bounds, lo < hi),
      And(lo <= left, left <= k, k <= right, right <= hi, right - left < hi - lo))
prove("first match at exit", And(bounds, lo >= hi), lo == k)
a, b, start, end = Ints("a b start end")
prove("candidate scan equals half-open overlap",
      And(bounds, lo == hi, 0 <= i, i < n, 0 <= j, j <= n, a < b, start < end,
          (b <= start) == (i < k), (a < end) == (i < j)),
      And(lo <= i, i < j) == And(b > start, a < end))

# indexedValue: the unique prefix [0,k) starts empty. Each accepted inclusive
# row extends it once. All positions i are quantified, including off-range ones.
old, added = And(0 <= i, i < k), And(k <= i, i <= j)
prove("empty partition", k == 0, Not(old))
prove("contiguous disjoint extension", And(0 <= k, k <= j, j < n),
      And(Not(And(old, added)), Or(old, added) == And(0 <= i, i < j + 1), k < j + 1, j + 1 <= n))
prove("complete partition", k == n, old == And(0 <= i, i < n))
prove("truncation split strictly shrinks", n >= 2, And(1 <= (n + 1) / 2, (n + 1) / 2 < n))
cap = constant("selection-analysis", "REQUEST_LIMIT")
remaining, used = Ints("remaining used")
prove("shared HTTP budget step", And(remaining > 0, used >= 0, remaining + used == cap),
      And(remaining - 1 >= 0, used + 1 <= cap, remaining - 1 + (used + 1) == cap))
# Sentences requiring up to 'cap' initial batches. If n > 64, the final
# chunk also contains at least two units, even for 64m+1 units.
width = constant("selection-analysis", "MAX_BATCH_UNITS")
for count in range(2, cap + 1):
    chunk = (n + count - 1) / count
    tail = n - (count - 1) * chunk
    prove(f"balanced batch size ({count})", And((count - 1) * width < n, n <= count * width),
          And(2 <= tail, tail <= chunk, chunk <= width))

# contextualWindow: the already located target fits before and after trimming.
p, size, limit = Ints("p size limit")
budget = If(size > limit, size, limit)
x = p - (budget - size) / 2
begin = If(x < 0, 0, If(x > n - budget, n - budget, x))
valid = And(n > limit, limit >= 0, p >= 0, size > 0, p + size <= n)
prove("context contains target", valid, And(begin >= 0, begin <= p, p + size <= begin + budget, begin + budget <= n))
prove("neighbor trim preserves target", And(valid, begin <= lo, lo <= p, p + size <= hi, hi <= begin + budget),
      And(0 <= lo, lo <= p, p + size <= hi, hi <= n, hi - lo <= budget))

# Event-level invariants assume one completion per start and one detach per subscription.
prove("pool admission", And(1 <= limit, limit <= 8, 0 <= n, n < limit), And(1 <= n + 1, n + 1 <= limit))
prove("pool completion", And(0 < n, n <= limit), And(0 <= n - 1, n - 1 < limit))
prove("last subscriber leaves", n > 0, And(n - 1 >= 0, (n - 1 == 0) == (n == 1)))
inserted = n + If(Bool("new_key"), 1, 0)
evicted = If(inserted > limit, inserted - 1, inserted)
prove("one LRU eviction suffices", And(0 <= n, n <= limit), And(0 <= evicted, evicted <= limit))
available, native, controls = Reals("available native controls")
gap, band = (constant("toolbar-layout", name) for name in ("GROUP_GAP", "HYSTERESIS"))
stacked = Bool("stacked")


def layout(previous):
    return If(Or(available <= 0, controls <= 0), previous,
              native + controls + gap > available - If(previous, band, 0))


prove("stable toolbar under repeated measurement", True, layout(layout(stacked)) == layout(stacked))
# Concrete counterexample to "prefetch never exceeds the horizon". The
# immediate successor is allowed even when the current clip alone exceeds it.
seconds, duration, horizon, ahead = Ints("seconds duration horizon ahead")
admitted = And(ahead >= 1, ahead < 6, Not(And(ahead > 1, seconds + duration > horizon)))
prove("later candidates respect horizon", And(admitted, ahead > 1), seconds + duration <= horizon)
witness = Solver()
witness.add(admitted, seconds >= 0, duration > 0, horizon == 12, seconds + duration > horizon)
if witness.check() != sat:
    raise AssertionError("expected an immediate-successor exception")
print("SAT horizon exceeded", witness.model())


# A slice uses an arbitrary parent view [base,base+n) inside a larger buffer.
# a and b are the integer endpoints after JS truncation (including negative indexing).
def clamp(offset, length):
    return If(offset < 0, If(length + offset < 0, 0, length + offset), If(offset > length, length, offset))


base, capacity = Ints("base capacity")
view = And(0 <= base, 0 <= n, base + n <= capacity)
first = clamp(a, n)
last = If(first > clamp(b, n), first, clamp(b, n))
child = last - first
prove("slice stays inside its parent", view, And(0 <= first, first <= last, last <= n, base + last <= capacity))
slot = If(And(0 <= i, i < child), 3 * (base + first + i), -3)
prove("valid slice addresses exactly one UTF-16 triple", And(view, 0 <= i, i < child),
      And(3 * (base + first) <= slot, slot + 2 < 3 * (base + last), slot + 2 < 3 * capacity))
prove("negative, empty or past-end reads expose no neighbor", And(view, Or(i < 0, i >= child)), slot + 2 < 0)
prove("nested slice equals a direct slice", And(view, 0 <= lo, lo <= hi, hi <= child, 0 <= i, i < hi - lo),
      And(3 * (base + first + lo) + 3 * i == 3 * (base + first + lo + i), base + first + lo + i < base + n))

# Fast mapping for a single identity-mapped BMP node versus visiting each UTF-16 unit.
lower, upper = If(a < base, 0, a - base), If(b > base + n, n, b - base)
prove("direct selection equals unit intersection", And(view, a <= b, 0 <= i, i < n),
      And(lower <= i, i < upper) == And(base + i + 1 > a, base + i < b))
prove("coalescing adjacent spans preserves the union", And(a <= b, b == start, start <= end),
      Or(And(a <= i, i < b), And(start <= i, i < end)) == And(a <= i, i < end))

# Unit offsets are re-based, not re-segmented, when truncation splits a request.
prove("split and rebase preserve the original source interval",
      And(0 <= start, start <= a, a < b, b <= end, end <= n),
      And(0 <= a - start, b - start <= end - start, start + (a - start) == a, start + (b - start) == b))
prove("every nonempty emitted batch advances", And(0 <= i, i < n, 0 < limit),
      And(i < If(i + limit < n, i + limit, n), If(i + limit < n, i + limit, n) <= n))

# Cancellation uses monotonically increasing integers, distinct from visible on/off values.
old_epoch, epoch, toggles, old_generation, generation, jumps = Ints("old_epoch epoch toggles old_generation generation jumps")
allowed = And(old_epoch == epoch, old_generation == generation)
events = And(old_epoch >= 0, old_generation >= 0, jumps >= 0, toggles >= 0,
             epoch == old_epoch + toggles, generation == old_generation + jumps)
prove("ABA: returning to the same setting cannot reauthorize an old operation", And(events, toggles >= 2), Not(allowed))
prove("returning to a previous index cannot authorize a previous jump", And(events, jumps > 0), Not(allowed))

# Greedy playhead-first cache admission. The first future clip is the documented
# exception, so remaining seconds can be negative only while exactly one is held.
free, memory, cost, time_left, sec, dur = Reals("free memory cost time_left sec dur")
room = And(free >= 0, free <= memory, cost >= 0, ahead >= 0, sec > 0, dur > 0,
           time_left <= sec, Or(time_left >= 0, ahead == 1))
accept = And(cost <= free, Or(ahead == 0, dur <= time_left))
free_next, time_next = If(accept, free - cost, free), If(accept, time_left - dur, time_left)
ahead_next = If(accept, ahead + 1, ahead)
prove("audio cache stays inside its byte cap", room, And(free_next >= 0, free_next <= memory))
prove("only a single future clip may exceed the seconds cap", room, And(time_next <= sec, Or(time_next >= 0, ahead_next == 1)))
prove("an over-budget successor excludes all later clips", And(room, time_left < 0), Not(accept))
prove("the active clip is retained when it fits by itself", And(room, ahead == 0, free == memory, cost <= memory), accept)
t0, t1, t2, t3, moment = Reals("t0 t1 t2 t3 moment")
end0 = If(t1 > t2, t2, t1)
prove("Fish overlapping intervals stay disjoint at the next start", And(t0 < t1, t0 < t2, t2 < t3),
      And(t0 < end0, end0 <= t1, Not(And(t0 <= moment, moment < end0, t2 <= moment, moment < t3))))


def disprove(name, constraints, claim):
    solver = Solver()
    solver.set(timeout=5000)
    solver.add(constraints, Not(claim))
    if solver.check() != sat:
        raise AssertionError("no witness: " + name)
    model = solver.model()
    print("SAT", name, {str(key): str(model[key]) for key in sorted(model.decls(), key=str)})


# Earlier algorithms. Corresponding generated TypeScript cases exercise the fixes.
disprove("an empty slice needs no bounds guard", And(base == 1, n == 0, i == 0, capacity == 2),
         3 * (base + i) >= 3 * capacity)
page_a, page_b, visible = Ints("page_a page_b visible")
disprove("filtering by the first block covers linked sentences",
         And(page_a >= 0, page_b == page_a + 1, visible == page_b), page_a == visible)
context_cap = constant("selection-analysis", "ANALYSIS_CONTEXT_LIMIT")
disprove("a prefix of a wider context always contains the target",
         And(valid, limit == 2000, n == 2001, p == 1000, size == 10), p + size - begin <= context_cap)
# Two future clips and sufficient memory. The old policy protected the
# later arrival and discarded the other when their total exceeded the cap.
later_arrives_last = Bool("later_arrives_last")
old_keeps_next = Or(t1 + t2 <= sec, Not(later_arrives_last))
disprove("preserving the latest arrival preserves the next clip",
         And(sec == 10, t1 > 0, t2 > 0, t1 <= sec, t2 <= sec), old_keeps_next)
disprove("the old enabled flag identifies the request", And(events, jumps == 1, toggles == 2), allowed)
disprove("a measured end is always the displayed end", And(t0 == 0, t1 == 2, t2 == 1, t3 == 3), end0 == t1)

# For each wire protocol this is the least possible number of responses, even
# if parameter negotiation and retry never occur. Reject only impossible inputs.
paragraph_size = constant("selection-analysis", "PARAGRAPH_BATCH_SIZE")
for label, size_per_request in (("sentence", width), ("paragraph", paragraph_size)):
    required = (n + size_per_request - 1) / size_per_request
    valid_budget = And(n > 0, 0 <= remaining, remaining <= cap)
    prove(label + " budget preflight rejects exactly the impossible sizes", valid_budget,
          (n > size_per_request * remaining) == (required > remaining))
    prove(label + " full batches and final tail cover every unit", n > 0,
          And((required - 1) * size_per_request < n, n <= required * size_per_request))

# Each accepted compatibility fallback spends one distinct resource. Removing
# controls and renaming the token field cannot increase the token budget.
controls_left, alias_left, tokens, removed = Ints("controls_left alias_left tokens removed")
min_tokens = 2048
smaller = If(tokens / 2 < min_tokens, min_tokens, tokens / 2)
options = And(0 <= controls_left, controls_left <= 2, 0 <= alias_left, alias_left <= 1, tokens >= min_tokens)
rank = controls_left + alias_left + tokens - min_tokens
prove("halving output tokens terminates at the floor", And(options, tokens > min_tokens),
      And(min_tokens <= smaller, smaller < tokens, rank > rank - tokens + smaller))
prove("removing optional controls cannot cycle", And(options, removed > 0, removed <= controls_left),
      And(rank - removed >= 0, rank - removed < rank))
prove("one budget field rename rules out an alias cycle", And(options, alias_left == 1),
      And(alias_left - 1 == 0, 0 <= rank - 1, rank - 1 < rank))
prove("no compatibility fallback can restart an exhausted operation", And(used == cap, remaining + used == cap),
      remaining <= 0)

# Offset preservation at both edges of an arbitrary plain run, including
# the one leading space skipped when the previous run already ends in a space.
skipped = If(Bool("skip_space"), 1, 0)
run = And(0 <= a, a < b, b <= capacity, a + skipped <= i, i < b)
slot_in_run = i - a - skipped
prove("copied run maps each UTF-16 unit to its own half-open source interval", run,
      And(0 <= slot_in_run, slot_in_run < b - a - skipped, a + skipped + slot_in_run == i, i + 1 <= capacity))
prove("a normalized glyph cannot be cut at an interior position", And(0 <= a, a < i, i < b, b <= n),
      And(a <= i - 1, i - 1 < b, a <= i, i < b))
paragraph, target = StringVal("Go. Wait. Go."), StringVal("Go.")
occurs = lambda offset: And(0 <= offset, offset + Length(target) <= Length(paragraph),
                            SubString(paragraph, offset, Length(target)) == target)
disprove("identical sentence and paragraph text determine both neighbors",
         And(occurs(a), occurs(b), a < b),
         And(SubString(paragraph, 0, a) == SubString(paragraph, 0, b),
             SubString(paragraph, a + 3, Length(paragraph)) == SubString(paragraph, b + 3, Length(paragraph))))
# The first reading has two separated fields. Erasing their separator
# yields the exact same string as a single, distinct number.
disprove("removing whitespace always preserves the first numeric value",
         And(1 <= a, a <= 9, 1 <= b, b <= 9, 10 <= n, n <= 99,
             Concat(IntToStr(a), IntToStr(b)) == IntToStr(n)), a == n)
