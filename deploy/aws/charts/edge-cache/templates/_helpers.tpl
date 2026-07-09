{{- define "edge-cache.name" -}}
{{- default "edge-cache" .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "edge-cache.labels" -}}
app.kubernetes.io/name: {{ include "edge-cache.name" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- define "edge-cache.selectorLabels" -}}
app.kubernetes.io/name: {{ include "edge-cache.name" . }}
{{- end -}}
