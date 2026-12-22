/*
Simulador Agroflorestal Regenera (SAR)
Copyright (C) 2026  Lucas Marques and Regenera Mata Atlântica

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

You should have received a copy of the GNU General Public License
along with this program. If not, see <https://www.gnu.org/licenses>.
*/

import { Fragment, useMemo, useState } from "react";
import { BoxProps, Button, Center, Container, Fieldset, Group, Loader, NumberInput, ScrollArea, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { useForm, UseFormReturnType } from "@mantine/form";
import { IconChevronRight, IconInfoCircle, IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import booleanEqual from "@turf/boolean-equal";
import { createField, CroppingSummary, deleteField, FieldWriteRequestData, getCroppingPatternList, updateField } from "../../apis/agroforestry";
import { showMutationError } from "../../apis/common";
import { useAuth } from '../../hooks/useAuth';
import { useProject } from "../../hooks/useProject";
import ConfirmButton from "../common/ConfirmButton";
import DeleteButton from "../common/DeleteButton";
import FieldView from "../common/FieldView";
import { showError, showSuccess } from "../common/notifications";
import { CropLegend, CroppingPatternsModal } from ".";
import FieldReport from "./FieldReport";

interface FieldMenuProps {
  inputsDisabled?: boolean;
  isCroppingComputing: boolean;
  onCroppingChange?: () => void;
}

export default function FieldMenu({
  inputsDisabled = false,
  isCroppingComputing,
  onCroppingChange = () => {},
}: FieldMenuProps) {
  const queryClient = useQueryClient();
  const project = useProject();

  if (!project) {
    throw new Error("FieldMenu has to be used within <ProjectProvider>");
  }
  const {
    farm,
    fields,
    initialFieldValues,
    selectedFieldIndex,
    unselectField,
    replaceField,
    removeField,
    resetField
  } = project;

  const field = selectedFieldIndex !== null ? fields[selectedFieldIndex] : undefined;
  const initialField = selectedFieldIndex !== null ? initialFieldValues[selectedFieldIndex] : undefined;

  const fieldSubmit = useMutation({
    mutationFn: initialField ? updateField : createField,
    onSuccess: (data) => {
      showSuccess(data.msg);
      queryClient.invalidateQueries({ predicate: (query) => { return query.queryKey[0] === 'fieldList' } });
      unselectField();
    },
    onError: showMutationError
  });

  const fieldDelete = useMutation({
    mutationFn: deleteField,
    onSuccess: (data) => {
      showSuccess(data.msg);
      queryClient.invalidateQueries({ predicate: (query) => { return query.queryKey[0] === 'fieldList' } });
      removeField();
    },
    onError: showMutationError
  });

  const fieldForm = useForm<FieldWriteRequestData>({
    mode: 'controlled',
    initialValues: {
      name: field?.name ?? "",
      farmId: farm.id,
      polygon: field?.polygon!,
      cropping: field?.cropping ?? {
        patternId: 0,
        rowsAngleDeg: 0,
        rowsOffsetM: 0,
        cropsOffsetM: 0,
      },
      traitValues: field?.traitValues ?? [],
    },
    validate: {
      name: (value) => {
        if (!value.trim().length) return 'Campo obrigatório';
      },
    },
    onValuesChange: (values) => {
      replaceField({
        ...values,
        polygon: field!.polygon,
        cropping: values.cropping ? {
          ...values.cropping,
          summary: field!.cropping?.summary,
        } : undefined,
      });
    },
    transformValues: (values) => ({
      ...values,
      name: values.name.trim(),
      cropping: values.cropping?.patternId ? values.cropping : null,
    })
  });

  const handleSubmit = () => {
    const fieldValidation = fieldForm.validate();

    if (fieldValidation.hasErrors)
      return showError("Há campos inválidos no formulário.", "Erro");

    const values = fieldForm.getTransformedValues();

    fieldSubmit.mutate({
      ...(initialField && {id: initialField.id}),
      data: {
        ...values,
        polygon: field!.polygon,
      },
    });
  };

  const handleUnsavedClose = () => {
    resetField();
    unselectField();
  };

  const deleteModalProps = initialField ? {
    title: "Deseja mesmo excluir essa área de cultivo?",
    children: (
      <Text size="sm" mb={20}>
        Ao confirmar, você <strong>removerá</strong> o cadastro do 
        SAF <Text span fw={700}>{initialField.name}</Text>,
        junto com todos os dados vinculados a ele.
      </Text>
    ),
    onConfirm: () => fieldDelete.mutate(initialField.id),
  } : {
    title: "Deseja mesmo excluir essa área de cultivo?",
    children: (
      <Text size="sm" mb={20}>
        Ao confirmar, você <strong>removerá</strong> a área desenhada.
      </Text>
    ),
    onConfirm: () => removeField(),
  };

  const fieldDeleteButton = 
    <Tooltip label="Excluir área de cultivo">
      <DeleteButton size="compact-md" confirmModal={deleteModalProps}/>
    </Tooltip>;

  const isFieldChanged = !initialField || fieldForm.isDirty() || !booleanEqual(fieldForm.values.polygon, field!.polygon);

  const closeButtonStyle = {
    variant: "outline",
    size: "compact-md",
    color: "var(--mantine-color-gray-6)",
  };

  const fieldCloseButton = initialField &&
    <Tooltip label="Fechar área de cultivo">
      {isFieldChanged ?
        <ConfirmButton
          modal={{
            title: "Deseja descartar as mudanças?",
            children: (
              <Text>
                Você está prestes a fechar o SAF <strong>{initialField.name}</strong>.
                Há mudanças não salvas nessa área. 
                Se fechar agora, elas serão descartadas.
              </Text>
            ),
            labels: { confirm: 'Descartar mudanças', cancel: 'Cancelar' },
            confirmProps: { color: 'red' },
            onConfirm: handleUnsavedClose,
          }}
          {...closeButtonStyle}
        >
          <IconX />
        </ConfirmButton> :
        <Button onClick={unselectField} {...closeButtonStyle}>
          <IconX />
        </Button>
      }
    </Tooltip>;

  const submitButton = isFieldChanged ?
    <Button
      size="lg"
      onClick={handleSubmit}
      loading={fieldSubmit.isPending}
      disabled={inputsDisabled}
    >
      Salvar SAF
    </Button> : undefined;

  const headerHeight = "50px";

  return (
    <Container p={0} style={{ height: '600px' }}>
    <Group justify="space-between" align="baseline" style={{height: headerHeight}}>
      {fieldDeleteButton}
      {fieldCloseButton}
    </Group>
    <Stack justify="space-between" style={{height: `calc(100% - ${headerHeight})`}}>
      <ScrollArea>
        <Stack justify="initial">
          <TextInput
            label="Nome do SAF"
            pb={10}
            disabled={inputsDisabled}
            {...fieldForm.getInputProps("name")}
          />
          <CroppingControls
            fieldForm={fieldForm}
            disabled={inputsDisabled}
            onChange={onCroppingChange}
          />
          {field!.cropping?.patternId ? (
            isCroppingComputing || field!.cropping.summary === undefined ? (
              <Center><Loader /></Center>
            ) : (
              <>
                <CroppingSummaryDetails summary={field!.cropping.summary} />
                {initialField && (
                  <FieldReport
                    field={field!}
                    hasUnsavedChanges={isFieldChanged}
                    disabled={inputsDisabled}
                  />
                )}
              </>
            )
          ) : undefined}
        </Stack>
      </ScrollArea>
      {submitButton}
    </Stack>
    </Container>
  )
}

function CroppingSummaryDetails({ summary }: { summary: CroppingSummary }) {
  const summaryTotals = (
    <Fieldset key="totals" legend="Total" fw={500} p={10} mb={10}>
      <Group gap="xs">
        <FieldView
          label="Quant."
          fz={14}
          legendProps={{fw: 500, c: "var(--mantine-color-gray-7)"}}
          >
          {summary.individualsCount} ind.
        </FieldView>
        <FieldView
          label="Densidade"
          fz={14}
          legendProps={{fw: 500, c: "var(--mantine-color-gray-7)"}}
          >
          {summary.densityPerHa} ind./ha
        </FieldView>
      </Group>
    </Fieldset>
  );

  const summaryCrops = Object.keys(summary.crops).sort().map(
    (key) => (
      <Fieldset key={key} legend={<CropLegend plant={summary.crops[key].plant} />} fw={500} p={10} mb={10}>
        <Group gap="xs">
          <FieldView
            label="Quant."
            fz={14}
            legendProps={{fw: 500, c: "var(--mantine-color-gray-7)"}}
            >
            {summary.crops[key].metrics.individualsCount} ind.
          </FieldView>
          <FieldView
            label="Densidade"
            fz={14}
            legendProps={{fw: 500, c: "var(--mantine-color-gray-7)"}}
            >
            {summary.crops[key].metrics.densityPerHa} ind./ha
          </FieldView>
        </Group>
      </Fieldset>
    )
  );
  
  return (
    <Fieldset fz="h3" legend="Resumo do cultivo">
      {summaryTotals}
      {summaryCrops}
    </Fieldset>
  );
}

interface CroppingControlsProps {
  fieldForm: UseFormReturnType<FieldWriteRequestData>,
  disabled: boolean,
  onChange: () => void,
}

function CroppingControls({ fieldForm, disabled, onChange }: CroppingControlsProps) {
  const offsetInputWidth = 110;
  const currentValues = fieldForm.getValues().cropping ?? null;

  const rowsAngleInputLabel =
    <Group>
      Ângulo (graus)
      <Tooltip label="Rotaciona as linhas a partir do eixo Norte-Sul (0°)">
        <IconInfoCircle size={18} />
      </Tooltip>
    </Group>;

  const rowsOffsetInputLabel =
    <Group justify="space-between" w={offsetInputWidth}>
      Das linhas
      <Tooltip label="Move as linhas transversalmente">
        <IconInfoCircle size={18} />
      </Tooltip>
    </Group>;

  const cropsOffsetInputLabel =
    <Group justify="space-between" w={offsetInputWidth}>
      Das plantas
      <Tooltip label="Move as plantas ao longo das linhas">
        <IconInfoCircle size={18} />
      </Tooltip>
    </Group>;

  type CroppingKey = 
    'cropping.patternId' |
    'cropping.rowsAngleDeg' |
    'cropping.rowsOffsetM' |
    'cropping.cropsOffsetM';

  const handleChange = (path: CroppingKey) => {
    return (value: any) => {
      onChange();
      fieldForm.setFieldValue(path, value);
    }
  };

  const handlePatternChange = (patternId: number) => {
    onChange();
    fieldForm.setFieldValue('cropping.patternId', patternId);
  };

  return (
    <Fieldset legend="Configuração do Cultivo">
      <CroppingPatternSelect 
        label="Padrão de cultivo"
        selectedPatternId={currentValues?.patternId}
        disabled={disabled}
        mb={5}
        onSelect={(patternId) => patternId !== currentValues?.patternId 
          ? handlePatternChange(patternId)
          : {}}
        onUnselect={() => fieldForm.setFieldValue('cropping.patternId', 0)}
      />
      {currentValues?.patternId ? <>
      <NumberInput
        key={fieldForm.key('cropping.rowsAngleDeg')}
        label={rowsAngleInputLabel}
        defaultValue={0}
        min={-180}
        max={180}
        step={5}
        mb={5}
        disabled={disabled}
        {...fieldForm.getInputProps('cropping.rowsAngleDeg')}
        onChange={handleChange('cropping.rowsAngleDeg')}
      />
      <Text fz="sm" fw={500}>Deslocamento (m)</Text>
      <Fieldset p={10}>
        <Group justify="space-evenly" gap="xs">
          <NumberInput
            key={fieldForm.key('cropping.rowsOffsetM')}
            label={rowsOffsetInputLabel}
            defaultValue={0}
            min={-100}
            max={100}
            allowedDecimalSeparators={['.',',']}
            decimalScale={2}
            step={0.5}
            w={offsetInputWidth}
            disabled={disabled}
            {...fieldForm.getInputProps('cropping.rowsOffsetM')}
            onChange={handleChange('cropping.rowsOffsetM')}
          />
          <NumberInput
            key={fieldForm.key('cropping.cropsOffsetM')}
            label={cropsOffsetInputLabel}
            defaultValue={0}
            min={-100}
            max={100}
            allowDecimal={true}
            allowedDecimalSeparators={['.',',']}
            decimalScale={2}
            step={0.25}
            w={offsetInputWidth}        
            disabled={disabled}
            {...fieldForm.getInputProps('cropping.cropsOffsetM')}
            onChange={handleChange('cropping.cropsOffsetM')}
          />
        </Group>
      </Fieldset>
      </> : <></>}
    </Fieldset>
  );
}

interface CroppingPatternSelectProps extends BoxProps {
  selectedPatternId?: number;
  label?: string;
  disabled?: boolean;
  onSelect: (patternId: number) => void;
  onUnselect: () => void;
}

function CroppingPatternSelect({ selectedPatternId, label, disabled, onSelect, onUnselect, ...boxProps }: CroppingPatternSelectProps) {
  const { user } = useAuth();
  const project = useProject();
  const [modalOpen, setModalOpen] = useState(false);

  const publicPatternsQueryOptions = {
    queryKey: [
      'croppingPatternList',
      'with_rows=false',
      'is_public=true',
    ],
    queryFn: getCroppingPatternList,
  };
  const userPatternsQueryOptions = {
    queryKey: [
      'croppingPatternList',
      'with_rows=false',
      `author_id=${user!.id}`,
    ],
    queryFn: getCroppingPatternList,
  };

  const userPatterns = useQuery(userPatternsQueryOptions);
  const publicPatterns = useQuery(publicPatternsQueryOptions);

  const selectedPattern = useMemo(() => {
    const allPatterns = [
      ...(userPatterns.data ?? []),
      ...(publicPatterns.data ?? []),
    ];
    return allPatterns.find(pattern => pattern.id === selectedPatternId);
  }, [userPatterns.data, publicPatterns.data, selectedPatternId]);

  const buttonLabel = selectedPattern?.name ?? 'Selecione um padrão';
  const tooltipLabel = selectedPattern?.name ?? 'Ver padrões disponíveis';

  const handleSelect = (patternId: number) => {
    setModalOpen(false);
    onSelect(patternId);
  };

  const handleUnselect = () => {
    setModalOpen(false);
    onUnselect();
  };

  const handlePatternDeleted = (patternId: number) => {
    project?.setFields(prev => prev.map((f) =>
      f.cropping?.patternId === patternId
        ? { ...f, cropping: { ...f.cropping, patternId: 0, summary: undefined } }
        : f
    ));
    if (patternId === selectedPatternId)
      onUnselect();
  };

  return (
    <Fragment>
      <Stack gap={4} {...boxProps}>
        {label && <Text fz="sm" fw={500}>{label}</Text>}
        <Tooltip label={tooltipLabel}>
          <Button
            variant="default"
            onClick={() => setModalOpen(true)}
            disabled={disabled}
            fullWidth
            justify="space-between"
            fw="initial"
            rightSection={<IconChevronRight size={16} />}
          >
            {buttonLabel}
          </Button>
        </Tooltip>
      </Stack>
      <CroppingPatternsModal
        title='Padrões de cultivo'
        size='75%'
        opened={modalOpen}
        selectedPatternId={selectedPatternId}
        onClose={() => setModalOpen(false)}
        onSelect={handleSelect}
        onUnselect={handleUnselect}
        onPatternDeleted={handlePatternDeleted}
      />
    </Fragment>
  )
}
