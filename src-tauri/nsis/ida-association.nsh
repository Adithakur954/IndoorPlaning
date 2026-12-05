!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\.ida" "" "IndoorPlanner.IDA"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.IDA" "" "Indoor Design Archive"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.IDA\DefaultIcon" "" "$INSTDIR\resources\ida.ico"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.IDA\shell\open\command" "" '"$INSTDIR\Indoor Planner.exe" "%1"'

  WriteRegStr SHCTX "Software\Classes\.stracer" "" "IndoorPlanner.Stracer"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.Stracer" "" "Legacy Indoor Planner Archive"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.Stracer\DefaultIcon" "" "$INSTDIR\resources\ida.ico"
  WriteRegStr SHCTX "Software\Classes\IndoorPlanner.Stracer\shell\open\command" "" '"$INSTDIR\Indoor Planner.exe" "%1"'
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'

  ; The floor-plan model's device is chosen once, here: the GPU when a real model run works on it
  ; (DirectML: integrated or dedicated), else the CPU. Saved in the data folder; every run uses it directly.
  ; If this step cannot run, the app detects once at its first start instead.
  CreateDirectory "$LOCALAPPDATA\com.indoorplanner.desktop"
  DetailPrint "Choosing GPU or CPU for the floor-plan model..."
  nsExec::ExecToLog '"$INSTDIR\payload\runtime\python\python.exe" -m floorplan device detect --file "$LOCALAPPDATA\com.indoorplanner.desktop\floorplan-device.json"'
  Pop $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $0 SHCTX "Software\Classes\.ida" ""
  StrCmp $0 "IndoorPlanner.IDA" 0 +2
  DeleteRegKey SHCTX "Software\Classes\.ida"
  DeleteRegKey SHCTX "Software\Classes\IndoorPlanner.IDA"
  ReadRegStr $0 SHCTX "Software\Classes\.stracer" ""
  StrCmp $0 "IndoorPlanner.Stracer" 0 +2
  DeleteRegKey SHCTX "Software\Classes\.stracer"
  DeleteRegKey SHCTX "Software\Classes\IndoorPlanner.Stracer"
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
