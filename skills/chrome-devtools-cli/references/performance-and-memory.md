# Performance & Memory Reference

Commands for recording and analyzing performance traces, capturing heap snapshots, and inspecting memory leaks.

## Performance

```bash
chrome-devtools performance_analyze_custom_track 1 "Components" --trackGroup "App" # Inspect a custom extensibility performance track
chrome-devtools performance_analyze_insight 1 "NAVIGATION_0" "LCPBreakdown" # Get more details on a specific Performance Insight (pageId, insightSetId, insightName)
chrome-devtools performance_start_trace 1 --reload true --autoStop false # Reload the page and record until performance_stop_trace
chrome-devtools performance_start_trace 1 --reload true --autoStop true --filePath "t.json.gz" # Start trace and save to a file
chrome-devtools performance_stop_trace 1 # Stops the active performance trace
chrome-devtools performance_stop_trace 1 --filePath "t.json.gz" # Stop trace and save to a file
```

## Memory

```bash
chrome-devtools get_memory_metrics 1 # Read lightweight JS heap and DOM memory metrics
chrome-devtools get_memory_metrics 1 --collectGarbage true # Force GC before reading memory metrics
chrome-devtools take_heapsnapshot 1 "./snap.heapsnapshot" # Capture a memory heap snapshot
```

### Memory Debugging

Offline heap snapshot inspection commands:

```bash
chrome-devtools get_heapsnapshot_summary "./snap.heapsnapshot" # Get snapshot summary stats
chrome-devtools compare_heapsnapshots "./base.heapsnapshot" "./target.heapsnapshot" # Compare two snapshots
chrome-devtools get_heapsnapshot_details "./snap.heapsnapshot" # Snapshot statistics and per-class aggregates (with class IDs)
chrome-devtools get_heapsnapshot_class_nodes "./snap.heapsnapshot" 18 # Inspect instances of a class (class ID from get_heapsnapshot_details)
chrome-devtools get_heapsnapshot_dominators "./snap.heapsnapshot" 123 # Dominator tree for node
chrome-devtools get_heapsnapshot_duplicate_strings "./snap.heapsnapshot" # Find duplicated strings
chrome-devtools get_heapsnapshot_edges "./snap.heapsnapshot" 123 # Node edges/references
chrome-devtools get_heapsnapshot_object_details "./snap.heapsnapshot" 123 # Object details by node ID
chrome-devtools get_heapsnapshot_retainers "./snap.heapsnapshot" 123 # Retaining objects
chrome-devtools get_heapsnapshot_retaining_paths "./snap.heapsnapshot" 123 # Shortest retaining paths
chrome-devtools analyze_heapsnapshot_contexts "./snap.heapsnapshot" # Rank V8 closure contexts holding dead captured variables (--retainedSize, --scopeInfoNodeId)
chrome-devtools query_heapsnapshot_objects "./snap.heapsnapshot" --isDetached true # Find detached DOM nodes (or filter by --className, --propertyName, --nodeType, --retainedSize, --selfSize, --sortBy)
chrome-devtools close_heapsnapshot "./snap.heapsnapshot" # Free memory from loaded snapshot
```
