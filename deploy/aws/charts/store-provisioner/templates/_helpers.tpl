{{- define "sp.name" -}}store-provisioner{{- end -}}
{{- define "sp.labels" -}}
app.kubernetes.io/name: {{ include "sp.name" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}
{{- define "sp.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sp.name" . }}
{{- end -}}
