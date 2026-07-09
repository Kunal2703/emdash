{{- define "nginx-cache.name" -}}
{{- default "nginx-cache" .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "nginx-cache.labels" -}}
app.kubernetes.io/name: {{ include "nginx-cache.name" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- define "nginx-cache.selectorLabels" -}}
app.kubernetes.io/name: {{ include "nginx-cache.name" . }}
{{- end -}}
