--------------------------- MODULE DurableThreads ---------------------------
(***************************************************************************)
(* The protocol of docs/design/durable-threads.md for one thread: several  *)
(* processes, a database, and a network that delays, repeats and loses     *)
(* requests. A process can crash, sleep past its time, or be replaced at   *)
(* any step.                                                               *)
(*                                                                         *)
(* The last four constants each switch one rule off. With a rule off, TLC  *)
(* must find a violation; that is how we know the rule and the check are   *)
(* both needed.                                                            *)
(***************************************************************************)
EXTENDS Naturals, Sequences, TLC

CONSTANTS
  Procs, Messages,
  Asks,            \* messages whose tool call needs the user's approval
  MaxTries, MaxCrashes, MaxExpiries,
  Fenced,          \* append is refused unless the caller owns the thread
  ReplayFirst,     \* a repeated append is recognised before ownership is checked
  AtomicFinish,    \* letting go of the thread is refused while the inbox has something
  MarkCutOff       \* a tool call found without a result is never run again

VARIABLES
  owner, live, state, tries, log, inbox,   \* the database
  minted, sent, crashes, expiries,         \* history and bounds
  proc,                                    \* what each process has in memory
  net,                                     \* append requests that may still arrive
  toolRuns                                 \* how often each message's tool started

db   == <<owner, live, state, tries, log, inbox>>
vars == <<db, minted, sent, crashes, expiries, proc, net, toolRuns>>

None == [kind |-> "none"]
Off  == [tok |-> 0, view |-> <<>>, req |-> None, fresh |-> FALSE]

Msg(m)    == [kind |-> "message", m |-> m]
Answer(m) == [kind |-> "answer", m |-> m]
Items     == {Msg(m) : m \in Messages} \cup {Answer(m) : m \in Asks}

Init ==
  /\ owner = 0 /\ live = FALSE /\ state = "idle" /\ tries = 0
  /\ log = <<>> /\ inbox = <<>>
  /\ minted = 0 /\ sent = {} /\ crashes = 0 /\ expiries = 0
  /\ proc = [p \in Procs |-> Off]
  /\ net = {}
  /\ toolRuns = [m \in Messages |-> 0]

Range(s) == {s[i] : i \in 1..Len(s)}
InLog(kind, m) == \E i \in 1..Len(log) : log[i].kind = kind /\ log[i].m = m
Last(s) == IF s = <<>> THEN [kind |-> "none"] ELSE s[Len(s)]

-----------------------------------------------------------------------------
(* The user. An answer can be sent once its question is saved. *)
Put(item) ==
  /\ item \notin sent
  /\ item.kind = "answer" => InLog("question", item.m)
  /\ inbox' = Append(inbox, item)
  /\ sent' = sent \cup {item}
  /\ tries' = 0
  /\ UNCHANGED <<owner, live, state, log, minted, crashes, expiries, proc, net, toolRuns>>

(* A client that got no response sends the same item again. *)
PutAgain(item) ==
  /\ item \in sent
  /\ \/ item \in Range(inbox)
     \/ InLog(item.kind, item.m)
  /\ UNCHANGED vars

Work == state = "running" \/ inbox # <<>>

Take(p) ==
  /\ proc[p].tok = 0
  /\ Work
  /\ owner = 0 \/ ~live
  /\ tries < MaxTries
  /\ minted' = minted + 1
  /\ owner' = minted + 1 /\ live' = TRUE
  /\ state' = "running" /\ tries' = tries + 1
  /\ proc' = [proc EXCEPT ![p] = [tok |-> minted + 1, view |-> log, req |-> None, fresh |-> FALSE]]
  /\ UNCHANGED <<log, inbox, sent, crashes, expiries, net, toolRuns>>

Renew(p) ==
  /\ proc[p].tok # 0 /\ owner = proc[p].tok /\ ~live
  /\ live' = TRUE
  /\ UNCHANGED <<owner, state, tries, log, inbox, minted, sent, crashes, expiries, proc, net, toolRuns>>

(* The owner is asleep or cut off for longer than its time. *)
Expire ==
  /\ live /\ expiries < MaxExpiries
  /\ live' = FALSE /\ expiries' = expiries + 1
  /\ UNCHANGED <<owner, state, tries, log, inbox, minted, sent, crashes, proc, net, toolRuns>>

(* With nobody left to renew it, the time always runs out. *)
Abandoned == live /\ \A p \in Procs : proc[p].tok # owner
RunOut ==
  /\ Abandoned /\ live' = FALSE
  /\ UNCHANGED <<owner, state, tries, log, inbox, minted, sent, crashes, expiries, proc, net, toolRuns>>

(* A crash. Its requests may still arrive. Local proof of death lets the    *)
(* next process take over at once, which is the same as `live` going false. *)
Crash(p) ==
  /\ proc[p].tok # 0 /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ live' = IF owner = proc[p].tok THEN FALSE ELSE live
  /\ proc' = [proc EXCEPT ![p] = Off]
  /\ UNCHANGED <<owner, state, tries, log, inbox, minted, sent, expiries, net, toolRuns>>

(* The app stops in good order. For a restart it gives its try back; when *)
(* the user quit, it leaves no tries, so the thread waits for them.       *)
Quit(p, goesOn) ==
  /\ proc[p].tok # 0 /\ proc[p].req = None /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ IF owner = proc[p].tok
     THEN /\ owner' = 0 /\ live' = FALSE
          /\ tries' = IF ~goesOn THEN MaxTries ELSE IF tries > 0 THEN tries - 1 ELSE 0
     ELSE UNCHANGED <<owner, live, tries>>
  /\ proc' = [proc EXCEPT ![p] = Off]
  /\ UNCHANGED <<state, log, inbox, minted, sent, expiries, net, toolRuns>>

(* The user has a thread that was left for them go on. *)
Continue ==
  /\ owner = 0 /\ tries = MaxTries /\ Work
  /\ tries' = 0
  /\ UNCHANGED <<owner, live, state, log, inbox, minted, sent, crashes, expiries, proc, net, toolRuns>>

-----------------------------------------------------------------------------
(* What the runner does next, decided only from the log it has read. *)
Send(p, entry, then) ==
  LET r == [kind |-> "append", tok |-> proc[p].tok, seq |-> Len(proc[p].view) + 1,
            entry |-> entry, then |-> then]
  IN /\ proc' = [proc EXCEPT ![p].req = r]
     /\ net' = net \cup {r}

Entry(kind, m) == [kind |-> kind, m |-> m]

Ready(p) == proc[p].tok # 0 /\ proc[p].req = None

(* An answer to a question that was already closed is kept but decides       *)
(* nothing: the runner looks at what came before it.                        *)
Closed(view, m) == \E i \in 1..Len(view) : view[i].kind = "closed" /\ view[i].m = m
Eff(p) == SelectSeq(proc[p].view,
            LAMBDA e : ~(e.kind = "answer" /\ Closed(proc[p].view, e.m)))

AtRest(p) ==
  \/ Eff(p) = <<>>
  \/ Last(Eff(p)).kind \in {"end", "message", "result", "cut", "final", "question", "closed"}

(* A question let go of the thread, so whoever takes it next finds what came  *)
(* in: the answer, or a message instead, which closes the question first.    *)
Drain(p) ==
  /\ Ready(p) /\ inbox # <<>> /\ AtRest(p)
  /\ LET last == Last(Eff(p))
         next == Head(inbox)
         decides == next = Answer(last.m)
         late == next.kind = "answer" /\ Closed(proc[p].view, next.m)
     IN IF last.kind = "question" /\ ~decides /\ ~late
        THEN Send(p, Entry("closed", last.m), "go")
        ELSE Send(p, Entry(next.kind, next.m), "go")
  /\ UNCHANGED <<db, minted, sent, crashes, expiries, toolRuns>>

(* The model: a call for the newest message without one, else a final reply. *)
AskModel(p) ==
  /\ Ready(p) /\ Eff(p) # <<>>
  /\ Last(Eff(p)).kind \in {"message", "result", "cut", "closed"}
  /\ LET m == Last(Eff(p)).m IN
       IF Last(Eff(p)).kind = "message"
       THEN Send(p, Entry(IF m \in Asks THEN "question" ELSE "call", m),
                 IF m \in Asks /\ inbox = <<>> THEN "wait" ELSE "go")
       ELSE Send(p, Entry("final", m), "go")
  /\ UNCHANGED <<db, minted, sent, crashes, expiries, toolRuns>>

(* `fresh`: this process saved the call or the approval itself, so the tool *)
(* has not started. Found in the log instead, it may have.                  *)
RunTool(p) ==
  /\ Ready(p) /\ Eff(p) # <<>>
  /\ Last(Eff(p)).kind \in {"call", "answer"}
  /\ LET m == Last(Eff(p)).m IN
       IF proc[p].fresh \/ ~MarkCutOff
       THEN /\ toolRuns' = [toolRuns EXCEPT ![m] = @ + 1]
            /\ Send(p, Entry("result", m), "go")
       ELSE /\ Send(p, Entry("cut", m), "go")
            /\ UNCHANGED toolRuns
  /\ UNCHANGED <<db, minted, sent, crashes, expiries>>

Finish(p) ==
  /\ Ready(p) /\ inbox = <<>> /\ Eff(p) # <<>>
  /\ Last(Eff(p)).kind \in {"final", "end"}
  /\ Send(p, Entry("end", Last(Eff(p)).m), "finish")
  /\ UNCHANGED <<db, minted, sent, crashes, expiries, toolRuns>>

-----------------------------------------------------------------------------
(* The database handles an append. Any request ever sent may arrive now,    *)
(* again, or long after its process is gone.                                *)
Owns(r) == IF Fenced THEN owner = r.tok ELSE TRUE

Replayed(r) ==
  /\ r.seq <= Len(log) /\ log[r.seq].tok = r.tok
  /\ ReplayFirst \/ owner = r.tok

LetsGo == {"finish", "wait"}

Outcome(r) ==
  CASE Replayed(r)                                                     -> "ok"
    [] ~Replayed(r) /\ ~Owns(r)                                        -> "not_owner"
    [] ~Replayed(r) /\ Owns(r) /\ Fenced /\ r.seq # Len(log) + 1       -> "not_owner"
    [] ~Replayed(r) /\ Owns(r) /\ (~Fenced \/ r.seq = Len(log) + 1)
         /\ r.then \in LetsGo /\ inbox # <<>> /\ AtomicFinish              -> "inbox_not_empty"
    [] OTHER                                                           -> "ok"

Commit(r) ==
  /\ log' = IF Fenced THEN Append(log, r.entry @@ [tok |-> r.tok])
            ELSE SubSeq(log, 1, r.seq - 1) \o <<r.entry @@ [tok |-> r.tok]>>
  /\ inbox' = SelectSeq(inbox, LAMBDA i : ~(i.kind = r.entry.kind /\ i.m = r.entry.m))
  /\ IF r.then \in LetsGo
     THEN /\ owner' = 0 /\ live' = FALSE /\ tries' = 0
          /\ state' = IF r.then = "wait" THEN "waiting" ELSE "idle"
     ELSE live' = TRUE /\ state' = "running" /\ UNCHANGED <<owner, tries>>

Learn(p, r, outcome) ==
  proc' = [proc EXCEPT ![p] =
    CASE outcome = "not_owner"       -> Off
      [] outcome = "inbox_not_empty" -> [@ EXCEPT !.req = None]
      [] outcome = "ok" /\ r.then \in LetsGo -> Off
      [] OTHER -> [@ EXCEPT !.req = None, !.fresh = TRUE,
                            !.view = Append(@, r.entry @@ [tok |-> r.tok])]]

Deliver(r, heard) ==
  LET outcome == Outcome(r) IN
  /\ IF outcome = "ok" /\ ~Replayed(r) THEN Commit(r) ELSE UNCHANGED db
  /\ \/ /\ heard
        /\ \E p \in Procs : proc[p].tok = r.tok /\ proc[p].req = r /\ Learn(p, r, outcome)
     \/ /\ ~heard /\ UNCHANGED proc
  /\ UNCHANGED <<minted, sent, crashes, expiries, net, toolRuns>>

-----------------------------------------------------------------------------
Next ==
  \/ \E i \in Items : Put(i) \/ PutAgain(i)
  \/ \E p \in Procs :
       \/ Take(p) \/ Renew(p) \/ Crash(p) \/ Quit(p, TRUE) \/ Quit(p, FALSE)
       \/ Drain(p) \/ AskModel(p) \/ RunTool(p) \/ Finish(p)
  \/ Continue \/ Expire \/ RunOut
  \/ \E r \in net : Deliver(r, TRUE) \/ Deliver(r, FALSE)

(* A live process keeps going, its requests arrive in the end, and somebody *)
(* looks for work.                                                          *)
Fairness ==
  /\ \A i \in Items : WF_vars(Put(i))
  /\ WF_vars(RunOut)
  /\ WF_vars(Continue)
  /\ WF_vars(\E p \in Procs : Take(p))
  /\ \A p \in Procs :
       /\ WF_vars(Drain(p) \/ AskModel(p) \/ RunTool(p) \/ Finish(p))
       /\ WF_vars(proc[p].req # None /\ Deliver(proc[p].req, TRUE))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* What must always hold. *)

NoMessageLost ==
  \A i \in sent : i \in Range(inbox) \/ InLog(i.kind, i.m)

NothingTwice ==
  /\ \A i, j \in 1..Len(log) :
       (i # j /\ log[i].kind # "end" /\ log[i].kind = log[j].kind) => log[i].m # log[j].m
  /\ \A i \in sent : ~(i \in Range(inbox) /\ InLog(i.kind, i.m))

ToolAtMostOnce == \A m \in Messages : toolRuns[m] <= 1

(* Once a later owner has written, an earlier one never writes again. *)
OwnersInOrder ==
  \A i, j \in 1..Len(log) : i < j => log[i].tok <= log[j].tok

(* A step a process was told is saved is in the log, at its place. *)
SavedMeansSaved ==
  \A p \in Procs : proc[p].tok # 0 =>
    /\ Len(proc[p].view) <= Len(log)
    /\ SubSeq(log, 1, Len(proc[p].view)) = proc[p].view

(* Nothing looks finished, or looks like it waits for the user, when it isn't. *)
HonestState ==
  /\ state = "idle" => (owner = 0 /\ (log = <<>> \/ Last(log).kind = "end"))
  /\ state = "waiting" => (owner = 0 /\ Last(log).kind = "question")

(* At rest, the model has replied after every message. *)
NothingUnanswered ==
  state = "idle" =>
    \A i \in 1..Len(log) : log[i].kind = "message" =>
      \E j \in i..Len(log) : log[j].kind = "final"

(* A finish that was saved is never reported to its process as lost. *)
FinishIsHeard ==
  \A p \in Procs :
    LET r == proc[p].req IN
    (r # None /\ r.seq <= Len(log) /\ log[r.seq].tok = r.tok) => Outcome(r) = "ok"

(* The inbox was empty at the moment the thread was let go. *)
SeenBeforeRest ==
  [][(state = "running" /\ state' # "running") => inbox = <<>>]_vars

(* Nobody goes on with a thread that was left for the user. *)
LeftAlone ==
  [][(tries = MaxTries /\ owner' # owner) => owner' = 0]_vars

LogOnlyGrows ==
  [][Len(log') >= Len(log) /\ SubSeq(log', 1, Len(log)) = log]_vars

(* With enough tries, everything sent is dealt with and the thread rests. *)
EverythingAnswered ==
  <>[]( /\ \A m \in Messages : Msg(m) \in sent
        /\ inbox = <<>> /\ state = "idle" /\ owner = 0 )
=============================================================================
